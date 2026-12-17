import { promises as fs } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { type KernelResult, MicroKernel, type StepModel } from "@scrapyard/kernel";
import type { PluginBus, ToolScope } from "@scrapyard/plugins";
import type {
  AgentDefinition,
  ExecutionProfile,
  HookRunResult,
  Session,
  TaskRecord,
} from "@scrapyard/protocol";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import { createUnifiedPatch } from "../code-mutate/unified-diff.js";
import { mergeTypeScriptEntities } from "../code-review/entity-merge.js";
import type {
  StructuralDiffReport,
  StructuralDiffService,
} from "../code-review/structural-diff.js";
import { projectWorkingState } from "../context/projection.js";
import type { SessionControlService } from "../control/service.js";
import { WorkflowConflictError } from "../errors.js";
import type { HookRunner } from "../hooks.js";
import { InstructionLoader } from "../instructions.js";
import { loadRuntimeManifestOverrides } from "../manifest-runtime.js";
import { RoutedAgentModel } from "../model/router.js";
import type { AgentModel, AgentStepGeneration, AgentToolDescriptor } from "../model/types.js";
import type { AgentMessageCodec } from "../plugins/agent-messages.js";
import type { ToolPolicy } from "../policy.js";
import type { SkillRuntime } from "../skills/runtime.js";
import type { EventStore } from "../store/event-store.js";
import type { WorkflowEngine } from "../workflow/engine.js";
import type { AgentDefinitionRegistry } from "./definitions.js";
import { ToolRouter } from "./tool-router.js";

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
  profile: ExecutionProfile;
  repairRounds: number;
  escalations: number;
};

export type MultiAgentOptions = {
  maxTokensPerSession?: number;
  defaultProfile?: ExecutionProfile;
  maxRepairRounds?: number;
  compactionTriggerChars?: number;
  maxReasoningChars?: number;
  githubEnabled?: boolean;
  hasMcpServers?: boolean;
  toolRouter?: ToolRouter;
  controls?: SessionControlService;
};

type CandidateAttempt = CandidateResult | null;

type TaskExecutionSummary = {
  winner: CandidateResult;
  candidatesTried: number;
  repairRounds: number;
  escalated: boolean;
};

export class MultiAgentScheduler {
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly activeRuns = new Map<string, Promise<MultiAgentResult>>();
  private readonly toolRouter: ToolRouter;
  private readonly defaultProfile: ExecutionProfile;
  private readonly maxRepairRounds: number;
  private readonly compactionTriggerChars: number;
  private readonly maxReasoningChars: number;
  private readonly maxTokensPerSession: number | undefined;
  private readonly githubEnabled: boolean;
  private readonly hasMcpServers: boolean;
  private readonly controls: SessionControlService | undefined;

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
    private readonly codec: AgentMessageCodec,
    private readonly instructions = new InstructionLoader(),
    options: MultiAgentOptions = {},
  ) {
    this.maxTokensPerSession = options.maxTokensPerSession;
    this.defaultProfile = options.defaultProfile ?? "adaptive";
    this.maxRepairRounds = options.maxRepairRounds ?? 2;
    this.compactionTriggerChars = options.compactionTriggerChars ?? 48_000;
    this.maxReasoningChars = options.maxReasoningChars ?? 12_000;
    this.githubEnabled = options.githubEnabled ?? false;
    this.hasMcpServers = options.hasMcpServers ?? false;
    this.toolRouter = options.toolRouter ?? new ToolRouter();
    this.controls = options.controls;
  }

  cancel(sessionId: string): { sessionId: string; cancelled: boolean } {
    this.store.getSession(sessionId);
    // Clear any cooperative pause so stop never leaves a waiter stranded.
    this.controls?.resume(sessionId, false);
    const controller = this.activeControllers.get(sessionId);
    if (!controller) {
      return { sessionId, cancelled: false };
    }
    controller.abort(new Error("session execution cancelled by user"));
    this.store.appendEvent(
      sessionId,
      this.store.getOrchestratorRunId(sessionId),
      "SESSION_CANCELLED",
      { reason: "user_requested" },
    );
    return { sessionId, cancelled: true };
  }

  async continueExecution(
    sessionId: string,
    requestOptions: { profile?: ExecutionProfile } = {},
  ): Promise<{
    resumedFromPause: boolean;
    dequeuedPrompts: number;
    execution: MultiAgentResult | null;
  }> {
    const session = this.store.getSession(sessionId);
    const resumeResult = this.controls?.resume(sessionId, true);
    if (resumeResult?.wasPaused && this.activeControllers.has(sessionId)) {
      return {
        resumedFromPause: true,
        dequeuedPrompts: 0,
        execution: null,
      };
    }
    let dequeuedPrompts = 0;
    if (this.controls) {
      while (true) {
        const queued = this.controls.dequeueNext(sessionId);
        if (!queued) {
          break;
        }
        this.store.appendFollowUpTask(sessionId, queued.content);
        dequeuedPrompts += 1;
      }
    }
    if (session.workflowMode !== "ACT") {
      return {
        resumedFromPause: resumeResult?.wasPaused ?? false,
        dequeuedPrompts,
        execution: null,
      };
    }
    const execution = await this.executeReadyTasks(sessionId, requestOptions);
    return {
      resumedFromPause: resumeResult?.wasPaused ?? false,
      dequeuedPrompts,
      execution,
    };
  }

  async retryTasks(
    sessionId: string,
    options: { taskId?: string; bumpThinking?: boolean; execute?: boolean } = {},
  ): Promise<{
    retriedTaskIds: string[];
    execution: MultiAgentResult | null;
  }> {
    const session = this.store.getSession(sessionId);
    if (options.bumpThinking) {
      this.controls?.moreThinking(sessionId, "Retry after previous failure");
    }
    const retried = this.store.resetBlockedTasks(sessionId, options.taskId);
    const retriedTaskIds = retried.map((task) => task.id);
    if (options.execute !== false && retriedTaskIds.length > 0 && session.workflowMode === "ACT") {
      const execution = await this.executeReadyTasks(sessionId);
      return { retriedTaskIds, execution };
    }
    return { retriedTaskIds, execution: null };
  }

  async compactNow(sessionId: string): Promise<{
    sessionId: string;
    changedFiles: string[];
    rendered: string;
  }> {
    const session = this.store.getSession(sessionId);
    const runId = this.store.getOrchestratorRunId(sessionId);
    const projection = await projectWorkingState(
      session.worktreePath,
      this.backend,
      this.structuralDiff,
      {
        taskTitle: session.plan?.objective ?? "session working state",
        verification: null,
        steering: this.store.listSteering(sessionId, true).map((item) => item.content),
      },
    );
    this.store.appendEvent(sessionId, runId, "CONTEXT_PROJECTED", {
      mode: "manual",
      changedFiles: projection.changedFiles,
      renderedChars: projection.rendered.length,
    });
    return {
      sessionId,
      changedFiles: projection.changedFiles,
      rendered: projection.rendered,
    };
  }

  executeReadyTasks(
    sessionId: string,
    requestOptions: { profile?: ExecutionProfile } = {},
  ): Promise<MultiAgentResult> {
    const active = this.activeRuns.get(sessionId);
    if (active) return active;
    const run = this.runReadyTasks(sessionId, requestOptions).finally(() => {
      this.activeRuns.delete(sessionId);
    });
    this.activeRuns.set(sessionId, run);
    return run;
  }

  private async runReadyTasks(
    sessionId: string,
    requestOptions: { profile?: ExecutionProfile },
  ): Promise<MultiAgentResult> {
    const session = this.store.getSession(sessionId);
    if (session.workflowMode !== "ACT") {
      throw new WorkflowConflictError("multi-agent execution requires ACT mode");
    }
    const controlState = this.controls?.getState(sessionId);
    const profile =
      requestOptions.profile ?? (controlState?.ultracode ? "thorough" : this.defaultProfile);
    const controller = new AbortController();
    this.activeControllers.set(sessionId, controller);

    const completedTaskIds: string[] = [];
    const blockedTaskIds: string[] = [];
    let candidatesTried = 0;
    let repairRounds = 0;
    let escalations = 0;

    try {
      while (!controller.signal.aborted) {
        await this.controls?.waitIfPaused(sessionId, controller.signal);
        const orchestratorRunId = this.store.createAgentRun({
          sessionId,
          role: "orchestrator",
          modelId: this.model.modelId,
          parentRunId: this.store.getOrchestratorRunId(sessionId),
          worktreePath: session.worktreePath,
          leaseDurationMs: LEASE_DURATION_MS,
        });
        let task = this.store.claimReadyTask(sessionId, orchestratorRunId, LEASE_DURATION_MS);
        if (!task && this.controls) {
          const queued = this.controls.dequeueNext(sessionId);
          if (queued) {
            this.store.appendFollowUpTask(sessionId, queued.content);
            task = this.store.claimReadyTask(sessionId, orchestratorRunId, LEASE_DURATION_MS);
          }
        }
        if (!task) {
          this.store.finishAgentRun(orchestratorRunId, {
            status: "completed",
            wallTimeMs: 0,
          });
          break;
        }
        const started = performance.now();
        const taskId = task.id;
        const heartbeat = setInterval(() => {
          try {
            this.store.heartbeatTask(taskId, orchestratorRunId, LEASE_DURATION_MS);
          } catch (error) {
            controller.abort(error);
          }
        }, LEASE_DURATION_MS / 3);
        heartbeat.unref();
        try {
          const result = await this.executeTask(
            session,
            task,
            orchestratorRunId,
            requestOptions.profile,
            controller.signal,
          );
          candidatesTried += result.candidatesTried;
          repairRounds += result.repairRounds;
          if (result.escalated) {
            escalations += 1;
          }
          completedTaskIds.push(task.id);
          this.store.updateTask(task.id, sessionId, "DONE", orchestratorRunId, {
            artifact: result,
          });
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
          if (controller.signal.aborted || /token budget exceeded/i.test(message)) {
            break;
          }
        } finally {
          clearInterval(heartbeat);
        }
      }
      return {
        sessionId,
        completedTaskIds,
        blockedTaskIds,
        candidatesTried,
        profile,
        repairRounds,
        escalations,
      };
    } finally {
      if (this.activeControllers.get(sessionId) === controller) {
        this.activeControllers.delete(sessionId);
      }
    }
  }

  private async executeTask(
    session: Session,
    task: TaskRecord,
    parentRunId: string,
    requestedProfile: ExecutionProfile | undefined,
    signal: AbortSignal,
  ): Promise<TaskExecutionSummary> {
    const projectDefinitions = await this.definitions.loadProjectDefinitions(session.worktreePath);
    const manifestOverrides = await loadRuntimeManifestOverrides(session.worktreePath);
    const controlState = this.controls?.getState(session.id);
    const ultracode = controlState?.ultracode === true;
    const profile =
      requestedProfile ??
      (ultracode ? "thorough" : undefined) ??
      manifestOverrides.executionProfile ??
      this.defaultProfile;
    const baseExplorerDefinition = this.definitions.forRole("explorer", projectDefinitions);
    const baseCoderDefinition = this.definitions.forRole("coder", projectDefinitions);
    const explorerDefinition: AgentDefinition =
      manifestOverrides.explorerMaxParallel !== undefined
        ? { ...baseExplorerDefinition, maxParallel: manifestOverrides.explorerMaxParallel }
        : baseExplorerDefinition;
    const resolvedBestOfN = ultracode
      ? Math.max(2, manifestOverrides.coderBestOfN ?? baseCoderDefinition.bestOfN)
      : (manifestOverrides.coderBestOfN ?? baseCoderDefinition.bestOfN);
    const coderDefinition: AgentDefinition = {
      ...baseCoderDefinition,
      bestOfN: resolvedBestOfN,
    };
    const coderProfile =
      this.model instanceof RoutedAgentModel
        ? this.model.profileForRoute(coderDefinition.modelRoute)
        : undefined;
    const baseRepairRounds =
      manifestOverrides.maxRepairRounds ?? coderProfile?.maxRepairRounds ?? this.maxRepairRounds;
    const effectiveMaxRepairRounds = ultracode ? Math.max(4, baseRepairRounds) : baseRepairRounds;
    const verifierDefinition = this.definitions.forRole("verifier", projectDefinitions);

    if (profile === "thorough") {
      const thorough = await this.executeThorough(
        session,
        task,
        parentRunId,
        explorerDefinition,
        coderDefinition,
        verifierDefinition,
        signal,
      );
      return { ...thorough, repairRounds: 0, escalated: false };
    }

    const steering = this.store.listSteering(session.id, true);
    const route = await this.toolRouter.route({
      definition: coderDefinition,
      objective: session.plan?.objective ?? task.title,
      taskTitle: task.title,
      verification:
        typeof task.artifact?.verification === "string" ? task.artifact.verification : null,
      steering: steering.map((message) => message.content),
      githubEnabled: this.githubEnabled,
      hasMcpServers: this.hasMcpServers,
    });

    if (profile === "adaptive" && route.recommendedProfile === "thorough") {
      this.store.appendEvent(session.id, parentRunId, "ESCALATED", {
        taskId: task.id,
        from: "adaptive",
        to: "thorough",
        reason: "task complexity triggered direct thorough escalation",
      });
      const thorough = await this.executeThorough(
        session,
        task,
        parentRunId,
        explorerDefinition,
        this.escalatedCoderDefinition(coderDefinition),
        verifierDefinition,
        signal,
      );
      return { ...thorough, repairRounds: 0, escalated: true };
    }

    const fastAttempt = await this.executeSingleWorktreeWithRepair(
      session,
      task,
      parentRunId,
      coderDefinition,
      verifierDefinition,
      signal,
      effectiveMaxRepairRounds,
    );
    if (fastAttempt.ok) {
      return {
        winner: fastAttempt.winner,
        candidatesTried: fastAttempt.attempts,
        repairRounds: fastAttempt.repairRounds,
        escalated: false,
      };
    }
    if (signal.aborted || profile === "fast") {
      throw new Error(fastAttempt.reason);
    }

    // Tier 3 Escalation: roll back was already performed; escalate to Explorer + Best-of-N
    this.store.appendEvent(session.id, parentRunId, "ESCALATED", {
      taskId: task.id,
      from: "single-worktree",
      to: "multi-worktree-best-of-n",
      repairRoundsTried: fastAttempt.repairRounds,
      reason: fastAttempt.reason,
    });
    const thorough = await this.executeThorough(
      session,
      task,
      parentRunId,
      explorerDefinition,
      this.escalatedCoderDefinition(coderDefinition),
      verifierDefinition,
      signal,
    );
    return {
      winner: thorough.winner,
      candidatesTried: fastAttempt.attempts + thorough.candidatesTried,
      repairRounds: fastAttempt.repairRounds,
      escalated: true,
    };
  }

  /**
   * Tier 1 + Tier 2: Single-worktree execution directly inside `session.worktreePath`
   * (zero extra `git worktree add`), guarded by a pre-task Shadow Git checkpoint and
   * up to `maxRepairRounds` closed-loop Verifier/Hook self-repair iterations.
   */
  private async executeSingleWorktreeWithRepair(
    session: Session,
    task: TaskRecord,
    parentRunId: string,
    coderDefinition: AgentDefinition,
    verifierDefinition: AgentDefinition,
    signal: AbortSignal,
    maxRepairRounds = this.maxRepairRounds,
  ): Promise<
    | { ok: true; winner: CandidateResult; attempts: number; repairRounds: number }
    | { ok: false; reason: string; attempts: number; repairRounds: number }
  > {
    const preTaskCheckpoint = this.store.saveCheckpoint(
      await this.backend.createCheckpoint(
        session.worktreePath,
        session.id,
        `pre-task:${task.id.slice(0, 8)}`,
      ),
      parentRunId,
    );
    const totalBudget = 1 + maxRepairRounds;
    let lastFailure = "single-worktree candidate failed";
    let repairRounds = 0;
    let attempts = 0;

    for (let round = 0; round < totalBudget; round += 1) {
      if (signal.aborted) {
        await this.backend.restoreCheckpoint(session.worktreePath, preTaskCheckpoint.sha);
        return { ok: false, reason: "session execution was cancelled", attempts, repairRounds };
      }
      attempts += 1;
      const isRepair = round > 0;
      let repairContext: Record<string, unknown> | undefined;
      if (isRepair) {
        repairRounds += 1;
        const projection = await projectWorkingState(
          session.worktreePath,
          this.backend,
          this.structuralDiff,
          {
            baseSha: preTaskCheckpoint.sha,
            taskTitle: task.title,
            verification:
              typeof task.artifact?.verification === "string" ? task.artifact.verification : null,
            recentFailures: [lastFailure],
            steering: this.store.listSteering(session.id, true).map((m) => m.content),
          },
        );
        this.store.appendEvent(session.id, parentRunId, "CONTEXT_PROJECTED", {
          taskId: task.id,
          round,
          changedFiles: projection.changedFiles,
          structuralSummary: projection.structuralSummary,
        });
        this.store.appendEvent(session.id, parentRunId, "REPAIR_ATTEMPTED", {
          taskId: task.id,
          round,
          reason: lastFailure,
        });
        repairContext = {
          round,
          previousFailure: lastFailure,
          workingStateProjection: projection.rendered,
        };
      }

      const runId = this.store.createAgentRun({
        sessionId: session.id,
        role: "coder",
        modelId: this.modelIdFor(coderDefinition),
        parentRunId,
        worktreePath: session.worktreePath,
        leaseDurationMs: LEASE_DURATION_MS,
      });
      const started = performance.now();
      const hooks: HookRunResult[] = [];
      try {
        this.store.appendEvent(session.id, runId, "SUBAGENT_DISPATCHED", {
          definition: coderDefinition.name,
          role: "coder",
          attempt: round + 1,
          taskId: task.id,
          worktreePath: session.worktreePath,
          singleWorktree: true,
        });
        const generated = await this.runKernel(
          session,
          runId,
          session.worktreePath,
          coderDefinition,
          {
            taskTitle: task.title,
            verification: task.artifact?.verification ?? null,
            executionTier: isRepair ? "tier-2-self-repair" : "tier-1-fast",
            ...(repairContext ? { repairBrief: repairContext } : {}),
          },
          signal,
        );
        const diffBeforeApply = await this.backend.runCommand(session.worktreePath, [
          "git",
          "diff",
          "--binary",
          preTaskCheckpoint.sha,
        ]);
        const statusResult = await this.backend.runCommand(session.worktreePath, [
          "git",
          "status",
          "--porcelain",
        ]);
        const hasPendingChanges =
          (statusResult.exitCode === 0 && statusResult.stdout.trim().length > 0) ||
          (diffBeforeApply.exitCode === 0 && diffBeforeApply.stdout.trim().length > 0);

        let patch = "";
        const extractedArtifactPatch = tryExtractPatch(generated.result);
        if (extractedArtifactPatch) {
          patch = extractedArtifactPatch;
          this.policy.validatePatch(patch);
          const preHooks = await this.hookRunner.run(
            session.worktreePath,
            "pre_tool_use",
            "apply_patch",
            { sessionId: session.id, toolCallId: runId, patch },
          );
          hooks.push(...preHooks);
          try {
            await this.backend.applyPatch(session.worktreePath, patch);
          } catch {
            // If a prior repair round left edits in the worktree, cleanly apply against pre-task base
            await this.backend.restoreCheckpoint(session.worktreePath, preTaskCheckpoint.sha);
            await this.backend.applyPatch(session.worktreePath, patch);
          }
          const postHooks = await this.hookRunner.run(
            session.worktreePath,
            "post_tool_use",
            "apply_patch",
            { sessionId: session.id, toolCallId: runId },
          );
          hooks.push(...postHooks);
        } else if (!hasPendingChanges) {
          throw new Error("coder did not produce any file modifications or apply_patch diff");
        }

        const onStopHooks = await this.hookRunner.run(session.worktreePath, "on_stop", "on_stop", {
          sessionId: session.id,
          agentRunId: runId,
        });
        hooks.push(...onStopHooks);

        const checkpoint = this.store.saveCheckpoint(
          await this.backend.createCheckpoint(
            session.worktreePath,
            session.id,
            `fast:${runId.slice(0, 8)}`,
          ),
          runId,
        );
        const diffResult = await this.backend.runCommand(session.worktreePath, [
          "git",
          "diff",
          "--binary",
          preTaskCheckpoint.sha,
          checkpoint.sha,
        ]);
        if (diffResult.exitCode !== 0 || !diffResult.stdout.trim()) {
          throw new Error(diffResult.stderr || "candidate produced an empty diff");
        }
        this.policy.validatePatch(diffResult.stdout);
        patch = diffResult.stdout;

        const structuralDiff: StructuralDiffReport = this.structuralDiff
          ? await this.structuralDiff.compareWorktree(
              session.worktreePath,
              preTaskCheckpoint.sha,
              checkpoint.sha,
            )
          : emptyStructuralDiff(preTaskCheckpoint.sha);

        const verification = await this.verifyCandidate(
          session,
          task,
          runId,
          session.worktreePath,
          diffResult.stdout,
          hooks,
          structuralDiff,
          verifierDefinition,
          signal,
        );
        const wallTimeMs = Math.round(performance.now() - started);
        this.store.finishAgentRun(runId, {
          status: verification.approved ? "completed" : "failed",
          wallTimeMs,
          ...generated.usage,
        });
        this.store.appendEvent(session.id, runId, "SUBAGENT_RESULT", {
          definition: coderDefinition.name,
          role: "coder",
          taskId: task.id,
          ok: verification.approved,
          verification: verification.reason,
          hooksPassed: hooks.every((hook) => !hook.result || hook.result.exitCode === 0),
          structuralDiff,
          singleWorktree: true,
        });
        if (verification.approved) {
          await this.backend.commitWorktree(
            session.worktreePath,
            `scrapyard(task): ${task.title.slice(0, 120)}`,
          );
          const pending = this.store.listSteering(session.id, true);
          this.store.consumeSteering(pending.map((message) => message.id));
          return {
            ok: true,
            attempts,
            repairRounds,
            winner: {
              agentRunId: runId,
              worktreePath: session.worktreePath,
              patch,
              diff: diffResult.stdout,
              hooks,
              approved: true,
              verification: verification.reason,
              wallTimeMs,
              structuralDiff,
              mergeInputs: [],
            },
          };
        }
        lastFailure = `verifier rejected candidate: ${verification.reason}`;
      } catch (error) {
        const message = errorMessage(error);
        lastFailure = message;
        this.store.finishAgentRun(runId, {
          status: "failed",
          wallTimeMs: Math.round(performance.now() - started),
        });
        this.store.appendEvent(session.id, runId, "SUBAGENT_RESULT", {
          definition: coderDefinition.name,
          role: "coder",
          taskId: task.id,
          ok: false,
          error: message,
          singleWorktree: true,
        });
        // Budget exceeded or abort should halt immediately without repair or escalation
        if (signal.aborted || /token budget exceeded/i.test(message)) {
          await this.backend.restoreCheckpoint(session.worktreePath, preTaskCheckpoint.sha);
          throw error;
        }
        // Restore clean state before repair if patch/hook threw mid-mutation
        await this.backend.restoreCheckpoint(session.worktreePath, preTaskCheckpoint.sha);
      }
    }

    await this.backend.restoreCheckpoint(session.worktreePath, preTaskCheckpoint.sha);
    return {
      ok: false,
      reason: `single-worktree execution failed after ${attempts} attempt(s): ${lastFailure}`,
      attempts,
      repairRounds,
    };
  }

  /**
   * Tier 3 / Thorough: Parallel Explorer reconnaissance + multi-worktree Best-of-N
   * candidates + Entity Merge + independent Verifier.
   */
  private async executeThorough(
    session: Session,
    task: TaskRecord,
    parentRunId: string,
    explorerDefinition: AgentDefinition,
    coderDefinition: AgentDefinition,
    verifierDefinition: AgentDefinition,
    signal: AbortSignal,
  ): Promise<{ winner: CandidateResult; candidatesTried: number }> {
    const steering = this.store.listSteering(session.id, true);
    const explorerSummaries = await this.explore(
      session,
      task,
      parentRunId,
      explorerDefinition,
      steering.map((message) => message.content),
      signal,
    );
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
          signal,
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
    const allPending = this.store.listSteering(session.id, true);
    this.store.consumeSteering(allPending.map((message) => message.id));
    return { winner, candidatesTried: attempts.length };
  }

  private escalatedCoderDefinition(definition: AgentDefinition): AgentDefinition {
    if (this.model instanceof RoutedAgentModel && this.model.hasRoute("coder_strong")) {
      return { ...definition, modelRoute: "coder_strong" };
    }
    return definition;
  }

  private modelIdFor(definition: AgentDefinition): string {
    if (this.model instanceof RoutedAgentModel) {
      return this.model.modelForRoute(definition.modelRoute).modelId;
    }
    return this.model.modelId;
  }

  private async explore(
    session: Session,
    task: TaskRecord,
    parentRunId: string,
    definition: AgentDefinition,
    steering: string[],
    signal: AbortSignal,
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
          signal,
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
    signal: AbortSignal,
  ): Promise<ExplorerSummary> {
    const runId = this.store.createAgentRun({
      sessionId: session.id,
      role: "explorer",
      modelId: this.modelIdFor(definition),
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
      const generation = await this.runKernel(
        session,
        runId,
        session.worktreePath,
        definition,
        {
          taskTitle: task.title,
          verification: task.artifact?.verification ?? null,
          focus,
        },
        signal,
      );
      this.store.finishAgentRun(runId, {
        status: "completed",
        wallTimeMs: Math.round(performance.now() - started),
        ...generation.usage,
      });
      this.store.appendEvent(session.id, runId, "SUBAGENT_RESULT", {
        definition: definition.name,
        role: "explorer",
        taskId: task.id,
        ok: true,
        summary: generation.result.content,
      });
      return {
        agentRunId: runId,
        content: generation.result.content,
        artifact: generation.result.artifact,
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
    signal: AbortSignal,
  ): Promise<CandidateAttempt> {
    const runId = this.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: this.modelIdFor(definition),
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
      const generated = await this.runKernel(
        session,
        runId,
        worktreePath,
        definition,
        {
          taskTitle: task.title,
          verification: task.artifact?.verification ?? null,
          explorerSummaries,
          candidate: index + 1,
        },
        signal,
      );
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
        : emptyStructuralDiff(checkpoint.parentSha);
      const mergeInputs = await Promise.all(
        structuralDiff.files.map(async (file) => {
          const base = await this.backend.runCommand(worktreePath, [
            "git",
            "show",
            `${checkpoint.parentSha}:${file.file}`,
          ]);
          const candidate = await this.backend.runCommand(worktreePath, [
            "git",
            "show",
            `${checkpoint.sha}:${file.file}`,
          ]);
          return {
            file: file.file,
            base: base.exitCode === 0 ? base.stdout : "",
            candidate: candidate.exitCode === 0 ? candidate.stdout : "",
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
        signal,
      );
      const wallTimeMs = Math.round(performance.now() - started);
      this.store.finishAgentRun(runId, {
        status: verification.approved ? "completed" : "failed",
        wallTimeMs,
        ...generated.usage,
      });
      this.store.appendEvent(session.id, runId, "SUBAGENT_RESULT", {
        definition: definition.name,
        role: "coder",
        taskId: task.id,
        ok: verification.approved,
        verification: verification.reason,
        hooksPassed: hooks.every((hook) => !hook.result || hook.result.exitCode === 0),
        structuralDiff,
      });
      return {
        agentRunId: runId,
        worktreePath,
        patch,
        diff: diffResult.stdout,
        hooks,
        approved: verification.approved,
        verification: verification.reason,
        wallTimeMs,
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
    signal: AbortSignal,
  ): Promise<{ approved: boolean; reason: string }> {
    const definition = verifierDefinition;
    const runId = this.store.createAgentRun({
      sessionId: session.id,
      role: "verifier",
      modelId: this.modelIdFor(definition),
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
      const generation = await this.runKernel(
        session,
        runId,
        worktreePath,
        definition,
        {
          taskTitle: task.title,
          verification: task.artifact?.verification ?? null,
          rawDiffBytes: Buffer.byteLength(diff),
          rawDiffFingerprint: stableHash(diff),
          hookResults: hooks,
          structuralDiff,
        },
        signal,
      );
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
    signal: AbortSignal,
  ): Promise<{
    result: KernelResult;
    usage: {
      promptTokens: number;
      cachedTokens: number;
      completionTokens: number;
    };
  }> {
    const taskTitle = String(artifacts.taskTitle ?? session.plan?.objective ?? "execute task");
    const routeDecision = await this.toolRouter.route({
      definition,
      objective: session.plan?.objective ?? taskTitle,
      taskTitle,
      verification: typeof artifacts.verification === "string" ? artifacts.verification : null,
      steering: this.store.listSteering(session.id, true).map((item) => item.content),
      githubEnabled: this.githubEnabled,
      hasMcpServers: this.hasMcpServers,
    });
    const routedToolNames = routeDecision.toolNames;
    const scope: ToolScope = {
      sessionId: session.id,
      agentRunId: runId,
      role: definition.role,
      groups: definition.toolGroups,
      toolNames: routedToolNames,
    };
    const tools = this.plugins.scoped(scope);
    const descriptors: AgentToolDescriptor[] = tools.list().map((tool) => ({
      name: tool.name,
      group: tool.group,
      description: tool.description,
      readOnly: tool.readOnly,
      ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
    }));
    const manifestOverrides = await loadRuntimeManifestOverrides(worktreePath);
    const routeProfile =
      this.model instanceof RoutedAgentModel
        ? this.model.profileForRoute(definition.modelRoute)
        : undefined;
    const effectiveCompactionRatio =
      manifestOverrides.compactionTriggerRatio ?? routeProfile?.compactionTriggerRatio ?? 0.75;
    const effectiveCompactionChars = Math.max(
      4_000,
      Math.round(this.compactionTriggerChars * (effectiveCompactionRatio / 0.75)),
    );
    const usage = { promptTokens: 0, cachedTokens: 0, completionTokens: 0 };
    const seenSteeringIds = new Set<string>();
    let projectedCutoff = 0;
    let projectedText: string | null = null;

    const stepModel: StepModel = {
      next: async (turn, stepSignal) => {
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
        // Measure the exact bounded text the next agent will see.
        if (turn.observations.length - projectedCutoff > 2) {
          const uncompactedChars = turn.observations
            .slice(projectedCutoff)
            .reduce((sum, obs) => sum + this.codec.observation(obs).length, 0);
          if (uncompactedChars >= effectiveCompactionChars) {
            const projection = await projectWorkingState(
              worktreePath,
              this.backend,
              this.structuralDiff,
              {
                taskTitle,
                verification:
                  typeof artifacts.verification === "string" ? artifacts.verification : null,
                steering: turn.steering ?? [],
              },
            );
            projectedCutoff = turn.observations.length - 2;
            projectedText = projection.rendered;
            this.store.appendEvent(session.id, runId, "CONTEXT_PROJECTED", {
              mode: "mid-loop",
              compactedObservations: projectedCutoff,
              uncompactedChars,
              changedFiles: projection.changedFiles,
            });
          }
        }
        const controlState = this.controls?.getState(session.id);
        const answerNow = this.controls?.consumeAnswerNow(session.id);
        const controlArtifacts: Record<string, unknown> = {
          ...(controlState
            ? {
                thinkingLevel: controlState.thinkingLevel,
                maxReasoningChars: this.controls?.effectiveReasoningBudget(
                  session.id,
                  this.maxReasoningChars,
                ),
                ultracode: controlState.ultracode,
              }
            : {}),
          ...(answerNow?.requested
            ? {
                forceAnswerNow: true,
                ...(answerNow.note ? { answerNowNote: answerNow.note } : {}),
              }
            : {}),
        };
        const turnForModel = {
          ...turn,
          artifacts: {
            ...turn.artifacts,
            ...controlArtifacts,
            ...(projectedText && projectedCutoff > 0
              ? {
                  midLoopProjection: projectedText,
                  midLoopProjectionCutoff: projectedCutoff,
                }
              : {}),
          },
        };
        this.store.renewAgentRunLease(runId, LEASE_DURATION_MS);
        const generation = (await this.model.step(
          definition,
          turnForModel,
          descriptors,
          stepSignal,
          ({ kind, attempt, limit }) => {
            this.store.appendEvent(session.id, runId, "MODEL_RESPONSE_REJECTED", {
              role: definition.role,
              kind,
              attempt,
              limit,
            });
          },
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
      signal,
      onFailure: (failure) => {
        this.store.appendEvent(session.id, runId, "KERNEL_FAILURE", {
          ...failure,
          role: definition.role,
          bundles: routeDecision.activatedBundles,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
        });
      },
      onBeforeStep: async () => {
        await this.controls?.waitIfPaused(session.id, signal);
        // Broadcast-safe steering: track seen IDs per run instead of destructively
        // consuming steering while parallel candidates may still be active.
        const pendingSteering = this.store
          .listSteering(session.id, true)
          .filter((item) => !seenSteeringIds.has(item.id));
        if (pendingSteering.length === 0) {
          return undefined;
        }
        for (const item of pendingSteering) {
          seenSteeringIds.add(item.id);
        }
        return pendingSteering.map((item) => item.content);
      },
    }).run({
      sessionId: session.id,
      agentRunId: runId,
      objective: taskTitle,
      systemPrompt: definition.systemPrompt,
      artifacts: {
        ...artifacts,
        ...(definition.role === "coder" ? { requiresWorkspaceEdit: true } : {}),
        skillsCatalog: this.skills.catalog(worktreePath),
        projectInstructions: this.instructions.load(worktreePath).content,
      },
    });
    return { result, usage };
  }
}

function emptyStructuralDiff(base: string): StructuralDiffReport {
  return {
    base,
    files: [],
    text: "",
    summary: {
      added: 0,
      deleted: 0,
      modified: 0,
      moved: 0,
      renamed: 0,
      formattingOnlyFiles: 0,
    },
  };
}

function tryExtractPatch(result: KernelResult): string | null {
  try {
    return extractPatch(result);
  } catch {
    return null;
  }
}

function extractPatch(result: KernelResult): string {
  const artifactPatch = result.artifact?.patch;
  if (typeof artifactPatch === "string" && artifactPatch.trim()) {
    return artifactPatch.endsWith("\n") ? artifactPatch : `${artifactPatch}\n`;
  }
  const fenced = result.content.match(/```(?:diff|patch)\n([\s\S]*?)```/);
  const patch = (fenced?.[1] ?? result.content).trimStart();
  if (!patch.startsWith("diff --git ")) {
    throw new Error("coder final response did not contain an apply_patch-compatible diff");
  }
  return patch.endsWith("\n") ? patch : `${patch}\n`;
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
