import { promises as fs } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { type KernelResult, MicroKernel, type StepModel } from "@scrapyard/kernel";
import type { PluginBus, ToolScope } from "@scrapyard/plugins";
import type { AgentDefinition, HookRunResult, Session, TaskRecord } from "@scrapyard/protocol";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import { createUnifiedPatch } from "../code-mutate/unified-diff.js";
import { mergeTypeScriptEntities } from "../code-review/entity-merge.js";
import type {
  StructuralDiffReport,
  StructuralDiffService,
} from "../code-review/structural-diff.js";
import { WorkflowConflictError } from "../errors.js";
import type { HookRunner } from "../hooks.js";
import { InstructionLoader } from "../instructions.js";
import type { AgentModel, AgentStepGeneration, AgentToolDescriptor } from "../model/types.js";
import type { ToolPolicy } from "../policy.js";
import type { SkillRuntime } from "../skills/runtime.js";
import type { EventStore } from "../store/event-store.js";
import type { WorkflowEngine } from "../workflow/engine.js";
import type { AgentDefinitionRegistry } from "./definitions.js";

const LEASE_DURATION_MS = 60_000;

export type ExplorerSummary = {
  agentRunId: string;
  content: string;
  artifact: Record<string, unknown> | null;
};

export type CandidateResult = {
  agentRunId: string;
  worktreePath: string;
  patch: string;
  diff: string;
  hooks: HookRunResult[];
  approved: boolean;
  verification: string;
  wallTimeMs: number;
  structuralDiff: StructuralDiffReport;
  mergeInputs: {
    file: string;
    base: string;
    candidate: string;
  }[];
};

export type MultiAgentResult = {
  sessionId: string;
  completedTaskIds: string[];
  blockedTaskIds: string[];
  candidatesTried: number;
};

type CandidateAttempt = CandidateResult | null;

export class MultiAgentScheduler {
  constructor(
    private readonly store: EventStore,
    private readonly backend: GitWorktreeBackend,
    private readonly hookRunner: HookRunner,
    private readonly definitions: AgentDefinitionRegistry,
    private readonly plugins: PluginBus,
    private readonly policy: ToolPolicy,
    private readonly workflow: WorkflowEngine,
    private readonly model: AgentModel,
    private readonly skills: SkillRuntime,
    private readonly structuralDiff: StructuralDiffService | null,
    private readonly instructions = new InstructionLoader(),
    private readonly maxTokensPerSession?: number,
  ) {}

  async executeReadyTasks(sessionId: string): Promise<MultiAgentResult> {
    const session = this.store.getSession(sessionId);
    if (session.workflowMode !== "ACT") {
      throw new WorkflowConflictError("multi-agent execution requires ACT mode");
    }
    const completedTaskIds: string[] = [];
    const blockedTaskIds: string[] = [];
    let candidatesTried = 0;
    while (true) {
      const orchestratorRunId = this.store.createAgentRun({
        sessionId,
        role: "orchestrator",
        modelId: this.model.modelId,
        parentRunId: this.store.getOrchestratorRunId(sessionId),
        worktreePath: session.worktreePath,
        leaseDurationMs: LEASE_DURATION_MS,
      });
      const task = this.store.claimReadyTask(sessionId, orchestratorRunId, LEASE_DURATION_MS);
      if (!task) {
        this.store.finishAgentRun(orchestratorRunId, {
          status: "completed",
          wallTimeMs: 0,
        });
        break;
      }
      const started = performance.now();
      try {
        const result = await this.executeTask(session, task, orchestratorRunId);
        candidatesTried += result.candidatesTried;
        completedTaskIds.push(task.id);
        this.store.updateTask(task.id, sessionId, "DONE", orchestratorRunId, { artifact: result });
        this.store.finishAgentRun(orchestratorRunId, {
          status: "completed",
          wallTimeMs: Math.round(performance.now() - started),
        });
      } catch (error) {
        const message = errorMessage(error);
        blockedTaskIds.push(task.id);
        this.store.updateTask(task.id, sessionId, "BLOCKED", orchestratorRunId, {
          error: message,
        });
        this.store.finishAgentRun(orchestratorRunId, {
          status: "failed",
          wallTimeMs: Math.round(performance.now() - started),
        });
        break;
      }
    }
    return { sessionId, completedTaskIds, blockedTaskIds, candidatesTried };
  }

  private async executeTask(
    session: Session,
    task: TaskRecord,
    parentRunId: string,
  ): Promise<{ winner: CandidateResult; candidatesTried: number }> {
    const projectDefinitions = await this.definitions.loadProjectDefinitions(session.worktreePath);
    const steering = this.store.listSteering(session.id, true);
    const explorerDefinition = this.definitions.forRole("explorer", projectDefinitions);
    const explorerSummaries = await this.explore(
      session,
      task,
      parentRunId,
      explorerDefinition,
      steering.map((message) => message.content),
    );
    const coderDefinition = this.definitions.forRole("coder", projectDefinitions);
    const verifierDefinition = this.definitions.forRole("verifier", projectDefinitions);
    const attempts = await Promise.allSettled(
      Array.from({ length: coderDefinition.bestOfN }, (_, index) =>
        this.runCandidate(
          session,
          task,
          parentRunId,
          coderDefinition,
          verifierDefinition,
          explorerSummaries,
          index,
        ),
      ),
    );
    const candidates = attempts
      .filter(
        (attempt): attempt is PromiseFulfilledResult<CandidateAttempt> =>
          attempt.status === "fulfilled",
      )
      .map((attempt) => attempt.value)
      .filter((candidate): candidate is CandidateResult => candidate?.approved === true);
    const winner = candidates.sort((left, right) => left.wallTimeMs - right.wallTimeMs)[0];
    if (!winner) {
      const reasons = attempts
        .map((attempt) =>
          attempt.status === "rejected"
            ? errorMessage(attempt.reason)
            : (attempt.value?.verification ?? "candidate rejected"),
        )
        .join("; ");
      throw new Error(`no verified candidate passed: ${reasons}`);
    }
    const applied = await this.workflow.applyPatch(session.id, winner.diff);
    if (!applied.ok) {
      const mergedPatch = await this.mergeCandidateChanges(session, winner);
      const retried = await this.workflow.applyPatch(session.id, mergedPatch);
      if (!retried.ok) {
        throw new Error(
          `${applied.error ?? "verified candidate could not be applied"}; entity merge also failed: ${retried.error ?? "unknown error"}`,
        );
      }
    }
    await this.backend.commitWorktree(
      session.worktreePath,
      `scrapyard(task): ${task.title.slice(0, 120)}`,
    );
    this.store.consumeSteering(steering.map((message) => message.id));
    return { winner, candidatesTried: attempts.length };
  }

  private async explore(
    session: Session,
    task: TaskRecord,
    parentRunId: string,
    definition: AgentDefinition,
    steering: string[],
  ): Promise<ExplorerSummary[]> {
    const lenses = [
      "entry points and public API",
      "dependencies and data flow",
      "tests and deterministic verification",
      "safety, scope, and regression risk",
    ].slice(0, definition.maxParallel);
    return Promise.all(
      lenses.map((lens, index) =>
        this.runExplorer(
          session,
          task,
          parentRunId,
          definition,
          `${lens}; steering: ${steering.join(" | ") || "none"}; lane=${index + 1}`,
        ),
      ),
    );
  }

  private async runExplorer(
    session: Session,
    task: TaskRecord,
    parentRunId: string,
    definition: AgentDefinition,
    focus: string,
  ): Promise<ExplorerSummary> {
    const runId = this.store.createAgentRun({
      sessionId: session.id,
      role: "explorer",
      modelId: this.model.modelId,
      parentRunId,
      worktreePath: session.worktreePath,
      leaseDurationMs: LEASE_DURATION_MS,
    });
    this.store.appendEvent(session.id, runId, "SUBAGENT_DISPATCHED", {
      definition: definition.name,
      role: "explorer",
      focus,
      taskId: task.id,
    });
    const started = performance.now();
    try {
      const result = await this.runKernel(session, runId, session.worktreePath, definition, {
        taskTitle: task.title,
        verification: task.artifact?.verification ?? null,
        focus,
      });
      this.store.finishAgentRun(runId, {
        status: "completed",
        wallTimeMs: Math.round(performance.now() - started),
        ...result.usage,
      });
      this.store.appendEvent(session.id, runId, "SUBAGENT_RESULT", {
        definition: definition.name,
        role: "explorer",
        taskId: task.id,
        ok: true,
        content: result.result.content.slice(0, 8_000),
      });
      return {
        agentRunId: runId,
        content: result.result.content,
        artifact: result.result.artifact,
      };
    } catch (error) {
      this.store.finishAgentRun(runId, {
        status: "failed",
        wallTimeMs: Math.round(performance.now() - started),
      });
      this.store.appendEvent(session.id, runId, "SUBAGENT_RESULT", {
        definition: definition.name,
        role: "explorer",
        taskId: task.id,
        ok: false,
        error: errorMessage(error),
      });
      throw error;
    }
  }

  private async runCandidate(
    session: Session,
    task: TaskRecord,
    parentRunId: string,
    definition: AgentDefinition,
    verifierDefinition: AgentDefinition,
    explorerSummaries: ExplorerSummary[],
    index: number,
  ): Promise<CandidateAttempt> {
    const runId = this.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: this.model.modelId,
      parentRunId,
      leaseDurationMs: LEASE_DURATION_MS,
    });
    const worktreeId = `${session.id}-candidate-${runId}`;
    const baseRef = await this.backend.headSha(session.worktreePath);
    const worktreePath = await this.backend.createWorktree(session.repoPath, worktreeId, baseRef);
    const started = performance.now();
    const hooks: HookRunResult[] = [];
    try {
      this.store.updateAgentRunWorktree(runId, worktreePath);
      this.store.appendEvent(session.id, runId, "SUBAGENT_DISPATCHED", {
        definition: definition.name,
        role: "coder",
        attempt: index + 1,
        taskId: task.id,
        worktreePath,
      });
      const generated = await this.runKernel(session, runId, worktreePath, definition, {
        taskTitle: task.title,
        verification: task.artifact?.verification ?? null,
        explorerSummaries,
        candidate: index + 1,
      });
      const statusResult = await this.backend.runCommand(worktreePath, [
        "git",
        "status",
        "--porcelain",
      ]);
      const mutatedViaTools = statusResult.exitCode === 0 && statusResult.stdout.trim().length > 0;
      let patch = "";
      if (!mutatedViaTools) {
        patch = extractPatch(generated.result);
        this.policy.validatePatch(patch);
        const preHooks = await this.hookRunner.run(worktreePath, "pre_tool_use", "apply_patch", {
          sessionId: session.id,
          toolCallId: runId,
          patch,
        });
        hooks.push(...preHooks);
        await this.backend.applyPatch(worktreePath, patch);
        const postHooks = await this.hookRunner.run(worktreePath, "post_tool_use", "apply_patch", {
          sessionId: session.id,
          toolCallId: runId,
        });
        hooks.push(...postHooks);
      }
      const onStopHooks = await this.hookRunner.run(worktreePath, "on_stop", "on_stop", {
        sessionId: session.id,
        agentRunId: runId,
      });
      hooks.push(...onStopHooks);
      const checkpoint = this.store.saveCheckpoint(
        await this.backend.createCheckpoint(worktreePath, session.id, `candidate:${runId}`),
        runId,
      );
      const diffResult = await this.backend.runCommand(worktreePath, [
        "git",
        "diff",
        "--binary",
        checkpoint.parentSha,
        checkpoint.sha,
      ]);
      if (diffResult.exitCode !== 0) {
        throw new Error(diffResult.stderr);
      }
      if (mutatedViaTools) {
        this.policy.validatePatch(diffResult.stdout);
        patch = diffResult.stdout;
      }
      const structuralDiff: StructuralDiffReport = this.structuralDiff
        ? await this.structuralDiff.compareWorktree(
            worktreePath,
            checkpoint.parentSha,
            checkpoint.sha,
          )
        : {
            base: checkpoint.parentSha,
            files: [],
            summary: {
              added: 0,
              deleted: 0,
              modified: 0,
              moved: 0,
              renamed: 0,
              formattingOnlyFiles: 0,
            },
            text: "Structural review plugin is not installed; raw diff remains authoritative.",
          };
      const mergeInputs = await Promise.all(
        structuralDiff.files.map(async (file) => {
          const base = await this.backend.runCommand(worktreePath, [
            "git",
            "show",
            `${checkpoint.parentSha}:${file.file}`,
          ]);
          return {
            file: file.file,
            base: base.exitCode === 0 ? base.stdout : "",
            candidate: await fs
              .readFile(path.join(worktreePath, file.file), "utf8")
              .catch(() => ""),
          };
        }),
      );
      const verification = await this.verifyCandidate(
        session,
        task,
        runId,
        worktreePath,
        diffResult.stdout,
        hooks,
        structuralDiff,
        verifierDefinition,
      );
      this.store.finishAgentRun(runId, {
        status: verification.approved ? "completed" : "failed",
        wallTimeMs: Math.round(performance.now() - started),
        ...generated.usage,
      });
      this.store.appendEvent(session.id, runId, "SUBAGENT_RESULT", {
        definition: definition.name,
        role: "coder",
        taskId: task.id,
        ok: verification.approved,
        verification: verification.reason,
        structuralDiff,
        diffSha256: stableHash(diffResult.stdout),
      });
      return {
        agentRunId: runId,
        worktreePath,
        patch,
        diff: diffResult.stdout,
        hooks,
        approved: verification.approved,
        verification: verification.reason,
        wallTimeMs: Math.round(performance.now() - started),
        structuralDiff,
        mergeInputs,
      };
    } catch (error) {
      this.store.finishAgentRun(runId, {
        status: "failed",
        wallTimeMs: Math.round(performance.now() - started),
      });
      this.store.appendEvent(session.id, runId, "SUBAGENT_RESULT", {
        definition: definition.name,
        role: "coder",
        taskId: task.id,
        ok: false,
        error: errorMessage(error),
      });
      return null;
    } finally {
      await this.backend.removeWorktree(session.repoPath, worktreePath);
    }
  }

  private async mergeCandidateChanges(
    session: Session,
    candidate: CandidateResult,
  ): Promise<string> {
    const patches: string[] = [];
    for (const input of candidate.mergeInputs) {
      if (![".ts", ".tsx", ".js", ".jsx"].includes(path.extname(input.file))) {
        throw new Error(`entity merge is not available for ${JSON.stringify(input.file)}`);
      }
      const currentPath = path.join(session.worktreePath, input.file);
      const current = await fs.readFile(currentPath, "utf8").catch(() => "");
      const merged = mergeTypeScriptEntities(input.file, input.base, current, input.candidate);
      if (!merged.ok || merged.text === null) {
        throw new Error(
          `entity merge conflict in ${input.file}: ${merged.conflicts
            .map((conflict) => conflict.reason)
            .join("; ")}`,
        );
      }
      patches.push(createUnifiedPatch(`a/${input.file}`, `b/${input.file}`, current, merged.text));
    }
    if (patches.length === 0) {
      throw new Error("candidate had no entity-mergeable changes");
    }
    return patches.join("");
  }

  private async verifyCandidate(
    session: Session,
    task: TaskRecord,
    parentRunId: string,
    worktreePath: string,
    diff: string,
    hooks: HookRunResult[],
    structuralDiff: StructuralDiffReport,
    verifierDefinition: AgentDefinition,
  ): Promise<{ approved: boolean; reason: string }> {
    const definition = verifierDefinition;
    const runId = this.store.createAgentRun({
      sessionId: session.id,
      role: "verifier",
      modelId: this.model.modelId,
      parentRunId,
      worktreePath,
      leaseDurationMs: LEASE_DURATION_MS,
    });
    this.store.appendEvent(session.id, runId, "SUBAGENT_DISPATCHED", {
      definition: definition.name,
      role: "verifier",
      taskId: task.id,
      candidateRunId: parentRunId,
    });
    const started = performance.now();
    try {
      const generation = await this.runKernel(session, runId, worktreePath, definition, {
        taskTitle: task.title,
        verification: task.artifact?.verification ?? null,
        rawDiffBytes: Buffer.byteLength(diff),
        rawDiffFingerprint: stableHash(diff),
        hookResults: hooks,
        structuralDiff,
      });
      const approved =
        generation.result.artifact?.approved === true &&
        generation.result.artifact.failedChecks === undefined;
      const reason =
        typeof generation.result.artifact?.reason === "string"
          ? generation.result.artifact.reason
          : generation.result.content;
      this.store.finishAgentRun(runId, {
        status: approved ? "completed" : "failed",
        wallTimeMs: Math.round(performance.now() - started),
        ...generation.usage,
      });
      this.store.appendEvent(session.id, runId, "SUBAGENT_RESULT", {
        definition: definition.name,
        role: "verifier",
        taskId: task.id,
        ok: approved,
        reason,
      });
      return { approved, reason };
    } catch (error) {
      this.store.finishAgentRun(runId, {
        status: "failed",
        wallTimeMs: Math.round(performance.now() - started),
      });
      throw error;
    }
  }

  private async runKernel(
    session: Session,
    runId: string,
    worktreePath: string,
    definition: AgentDefinition,
    artifacts: Record<string, unknown>,
  ): Promise<{
    result: KernelResult;
    usage: {
      promptTokens: number;
      cachedTokens: number;
      completionTokens: number;
    };
  }> {
    const scope: ToolScope = {
      sessionId: session.id,
      agentRunId: runId,
      role: definition.role,
      groups: definition.toolGroups,
      ...(definition.toolNames.length > 0 ? { toolNames: definition.toolNames } : {}),
    };
    const tools = this.plugins.scoped(scope);
    const toolAllowlist = definition.toolNames.length > 0 ? new Set(definition.toolNames) : null;
    const descriptors: AgentToolDescriptor[] = tools
      .list()
      .filter((tool) => !toolAllowlist || toolAllowlist.has(tool.name))
      .map((tool) => ({
        name: tool.name,
        group: tool.group,
        description: tool.description,
        readOnly: tool.readOnly,
        ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
      }));
    const usage = { promptTokens: 0, cachedTokens: 0, completionTokens: 0 };
    const stepModel: StepModel = {
      next: async (turn) => {
        if (this.maxTokensPerSession !== undefined) {
          const priorTokens = this.store
            .listAgentRuns(session.id)
            .reduce((sum, run) => sum + run.promptTokens + run.completionTokens, 0);
          const currentTokens = priorTokens + usage.promptTokens + usage.completionTokens;
          if (currentTokens >= this.maxTokensPerSession) {
            this.store.appendEvent(session.id, runId, "BUDGET_EXCEEDED", {
              usedTokens: currentTokens,
              maxTokensPerSession: this.maxTokensPerSession,
            });
            throw new Error(
              `session token budget exceeded (${currentTokens}/${this.maxTokensPerSession} tokens)`,
            );
          }
        }
        this.store.renewAgentRunLease(runId, LEASE_DURATION_MS);
        const generation = (await this.model.step(
          definition,
          turn,
          descriptors,
        )) as AgentStepGeneration;
        usage.promptTokens += generation.promptTokens;
        usage.cachedTokens += generation.cachedTokens;
        usage.completionTokens += generation.completionTokens;
        this.store.appendEvent(session.id, runId, "LEASE_RENEWED", {
          leaseDurationMs: LEASE_DURATION_MS,
          promptTokens: generation.promptTokens,
          cachedTokens: generation.cachedTokens,
        });
        return generation.step;
      },
    };
    const result = await new MicroKernel(stepModel, tools, {
      maxSteps: 16,
      onBeforeStep: () => {
        const pendingSteering = this.store.listSteering(session.id, true);
        if (pendingSteering.length === 0) {
          return undefined;
        }
        this.store.consumeSteering(pendingSteering.map((item) => item.id));
        return pendingSteering.map((item) => item.content);
      },
    }).run({
      sessionId: session.id,
      agentRunId: runId,
      objective: String(artifacts.taskTitle ?? session.plan?.objective ?? "execute task"),
      systemPrompt: definition.systemPrompt,
      artifacts: {
        ...artifacts,
        skillsCatalog: this.skills.catalog(worktreePath),
        projectInstructions: this.instructions.load(worktreePath).content,
      },
    });
    return { result, usage };
  }
}

function extractPatch(result: KernelResult): string {
  const artifactPatch = result.artifact?.patch;
  if (typeof artifactPatch === "string" && artifactPatch.trim()) {
    return artifactPatch;
  }
  const fenced = result.content.match(/```(?:diff|patch)\n([\s\S]*?)```/);
  const patch = fenced?.[1]?.trim() || result.content.trim();
  if (!patch.startsWith("diff --git ")) {
    throw new Error("coder final response did not contain an apply_patch-compatible diff");
  }
  return patch;
}

function stableHash(value: string): string {
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
