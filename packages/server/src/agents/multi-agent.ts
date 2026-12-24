import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { type KernelResult, MicroKernel, type StepModel } from "@scrapyard/kernel";
import type { ContextManagement, ToolScope } from "@scrapyard/plugins";
import type {
  ActRequest,
  AgentDefinition,
  CheckpointRecord,
  ExecutionProfile,
  Harness2Options,
  HookRunResult,
  Session,
  TaskRecord,
} from "@scrapyard/protocol";
import { harness2OptionsSchema } from "@scrapyard/protocol";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import { createUnifiedPatch } from "../code-mutate/unified-diff.js";
import { replacementStep } from "../code-mutate/whole-file.js";
import { mergeTypeScriptEntities } from "../code-review/entity-merge.js";
import type {
  StructuralDiffReport,
  StructuralDiffService,
} from "../code-review/structural-diff.js";
import { isScriptFile } from "../code-search/script-files.js";
import { type ContextOptions, contextBudget, defaultContextBudget } from "../context/budget.js";
import { projectWorkingState } from "../context/projection.js";
import { RunReview } from "../context/review.js";
import { ContextCapacityError, RunContext } from "../context/run-context.js";
import type { SessionControlService } from "../control/service.js";
import { ContextOverflowError, WorkflowConflictError } from "../errors.js";
import type { HookRunner } from "../hooks.js";
import { InstructionLoader } from "../instructions.js";
import { proposeDeliveryImport } from "../lsp-verify/delivery.js";
import type { DiagnosticVerifier } from "../lsp-verify/diagnostic-diff.js";
import { loadRuntimeManifestOverrides } from "../manifest-runtime.js";
import { OpenAICompatibleAgentModel } from "../model/openai-agent.js";
import { OutputLimitError } from "../model/output-budget.js";
import { RoutedAgentModel } from "../model/router.js";
import type { AgentModel, AgentStepGeneration } from "../model/types.js";
import { RunUsage } from "../model/usage.js";
import type { AgentMessageCodec } from "../plugins/agent-messages.js";
import type { ScopeAgentTools } from "../plugins/integration-access.js";
import type { ToolPolicy } from "../policy.js";
import type { SkillRuntime } from "../skills/runtime.js";
import type { EventStore } from "../store/event-store.js";
import { taskEnvironment } from "../store/task-environment.js";
import type { WorkflowEngine } from "../workflow/engine.js";
import { canReviewPatch, reviewChecks, reviewPatch } from "./candidate-review.js";
import type { AgentDefinitionRegistry } from "./definitions.js";
import { approvedObjective, editPhase, focusedPath, smallSource } from "./focused-edit.js";
import {
  Harness2,
  type HarnessTrial,
  libraryKey,
  type TrialOutcome,
  taskDomain,
  trialDefinition,
  trialTools,
} from "./harness2.js";
import { minimalTool, ToolRouter } from "./tool-router.js";

const LEASE_DURATION_MS = 60_000;

export type ExplorerSummary = {
  agentRunId: string;
  content: string;
  artifact: Record<string, unknown> | null;
};

export type CandidateResult = {
  handoffs?: unknown;
  verifiedTree?: string;
  verifiedHead?: string;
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
  diagnosticVerifier?: DiagnosticVerifier;
  deliveryImports?: boolean;
  maxTokensPerSession?: number;
  defaultProfile?: ExecutionProfile;
  maxRepairRounds?: number;
  compactionTriggerChars?: number;
  contextBudget?: ContextOptions | undefined;
  contextReview?: boolean;
  contextManagement?: ContextManagement;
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
  private readonly harness2 = new Harness2();
  private readonly deliveryImports: boolean;
  private readonly diagnostics: DiagnosticVerifier | undefined;
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly activeRuns = new Map<string, Promise<MultiAgentResult>>();
  private readonly toolRouter: ToolRouter;
  private readonly defaultProfile: ExecutionProfile;
  private readonly maxRepairRounds: number;
  private readonly compactionTriggerChars: number;
  private readonly contextOptions: ContextOptions;
  private readonly contextReview: boolean;
  private readonly contextManagement: ContextManagement | undefined;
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
    private readonly scopeAgentTools: ScopeAgentTools,
    private readonly policy: ToolPolicy,
    private readonly workflow: WorkflowEngine,
    private readonly model: AgentModel,
    private readonly skills: SkillRuntime,
    private readonly structuralDiff: StructuralDiffService | null,
    private readonly codec: AgentMessageCodec,
    private readonly instructions = new InstructionLoader(),
    options: MultiAgentOptions = {},
  ) {
    this.deliveryImports = options.deliveryImports === true;
    this.diagnostics = options.diagnosticVerifier;
    this.maxTokensPerSession = options.maxTokensPerSession;
    this.defaultProfile = options.defaultProfile ?? "adaptive";
    this.maxRepairRounds = options.maxRepairRounds ?? 2;
    this.compactionTriggerChars = options.compactionTriggerChars ?? 48_000;
    this.contextManagement = options.contextManagement;
    this.contextOptions = options.contextBudget ?? {};
    this.contextReview = options.contextReview === true;
    contextBudget(this.contextOptions);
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
    requestOptions: ActRequest = {},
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
    const queued = new Set(this.store.listQueuedPrompts(sessionId).map((p) => p.id));
    if (session.workflowMode !== "ACT") {
      return {
        resumedFromPause: resumeResult?.wasPaused ?? false,
        dequeuedPrompts: 0,
        execution: null,
      };
    }
    const execution = await this.executeReadyTasks(sessionId, requestOptions);
    return {
      resumedFromPause: resumeResult?.wasPaused ?? false,
      dequeuedPrompts: this.store
        .listQueuedPrompts(sessionId, false)
        .filter((p) => queued.has(p.id) && p.status === "dispatched").length,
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
    queued: boolean;
    requestSeq: number;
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
        steering: this.store.steeringIntent(sessionId),
      },
    );
    const request = this.store.appendEvent(sessionId, runId, "CONTEXT_COMPACT_REQUESTED", {
      mode: "manual",
      changedFiles: projection.changedFiles,
      renderedChars: projection.rendered.length,
    });
    return {
      sessionId,
      changedFiles: projection.changedFiles,
      rendered: projection.rendered,
      queued: true,
      requestSeq: request.seq,
    };
  }

  private draining = false;

  async drain() {
    this.draining = true;
    // A paused waiter has no next step to finish. Leave the pause durable
    // instead of treating shutdown as permission to resume.
    for (const [id, controller] of this.activeControllers)
      if (this.controls?.isPaused(id)) controller.abort(new Error("Gateway stopped during pause"));
    await Promise.allSettled([...this.activeRuns.values()]);
  }

  async inspectTaskCommit(runId: string, sessionId: string) {
    const effect = this.store.pendingTaskEffect(runId);
    if (effect?.eventType !== "TASK_COMMIT_INTENT") return;
    const session = this.store.getSession(sessionId);
    const checkpoint = this.store.getCheckpoint(sessionId, String(effect.payload.checkpoint));
    const sha = await this.backend.verifyTaskCommit(
      session.repoPath,
      session.worktreePath,
      checkpoint,
      String(effect.payload.nonce),
    );
    if (sha) return { seq: effect.seq, sha };
  }

  private async matchesPreviousTask(session: Session, task: TaskRecord) {
    // A fresh follow-up can intentionally target later user changes. Only
    // continue a multi-step approved plan from its latest completed owner.
    if (!task.dependencies.length && !session.plan?.tasks.some((step) => step.id === task.id))
      return true;
    const previous = this.store.lastCompletedTask(session.id);
    if (!previous) return true;
    const { verifiedHead, promotedTree } = previous.payload;
    if (typeof verifiedHead === "string" && typeof promotedTree === "string") {
      return this.backend.matchesPromotion(
        session.repoPath,
        session.worktreePath,
        session.id,
        verifiedHead,
        promotedTree,
      );
    }
    const receipt = await this.inspectTaskCommit(previous.agentRunId, session.id);
    // A missing receipt cannot authorize a new mutation.
    return !!receipt && (verifiedHead === undefined || receipt.sha === verifiedHead);
  }

  isExecuting(sessionId: string) {
    return this.activeRuns.has(sessionId);
  }

  executeReadyTasks(
    sessionId: string,
    requestOptions: ActRequest = {},
    mode: "interactive" | "background" = "interactive",
  ): Promise<MultiAgentResult> {
    if (this.draining) return Promise.reject(new WorkflowConflictError("Gateway draining"));
    const active = this.activeRuns.get(sessionId);
    if (active) return active;
    const run = this.runReadyTasks(sessionId, requestOptions, mode).finally(() => {
      this.activeRuns.delete(sessionId);
    });
    this.activeRuns.set(sessionId, run);
    return run;
  }

  private async runReadyTasks(
    sessionId: string,
    requestOptions: ActRequest,
    mode: "interactive" | "background",
  ): Promise<MultiAgentResult> {
    const session = this.store.getSession(sessionId);
    if (session.workflowMode !== "ACT") {
      throw new WorkflowConflictError("multi-agent execution requires ACT mode");
    }
    const controlState = this.controls?.getState(sessionId);
    const choice = this.store.workExecution(sessionId);
    const requested =
      requestOptions.profile ??
      (controlState?.ultracode
        ? "thorough"
        : choice.profile === "inherit"
          ? undefined
          : choice.profile);
    const profile = requested ?? this.defaultProfile;
    const controller = new AbortController();
    this.activeControllers.set(sessionId, controller);

    const completedTaskIds: string[] = [];
    const blockedTaskIds: string[] = [];
    let candidatesTried = 0;
    let repairRounds = 0;
    let escalations = 0;

    try {
      while (!controller.signal.aborted && !this.draining) {
        // One background lease per scan. A manual ACT still drains its plan.
        if (
          mode === "background" &&
          (completedTaskIds.length + blockedTaskIds.length > 0 ||
            this.controls?.isPaused(sessionId))
        )
          break;
        try {
          await this.controls?.waitIfPaused(sessionId, controller.signal);
        } catch (error) {
          if (this.draining && controller.signal.aborted) break;
          throw error;
        }
        if (this.draining || controller.signal.aborted) break;
        const orchestratorRunId = this.store.createAgentRun({
          sessionId,
          role: "orchestrator",
          modelId: this.model.modelId,
          parentRunId: this.store.getOrchestratorRunId(sessionId),
          worktreePath: session.worktreePath,
          leaseDurationMs: LEASE_DURATION_MS,
        });
        const task = this.store.claimReadyTask(
          sessionId,
          orchestratorRunId,
          LEASE_DURATION_MS,
          mode === "background" && this.controls ? "automatic" : !!this.controls,
        );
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
        let checkpointMismatch = false;
        try {
          // A failed Git read needs the same hold as an explicit mismatch.
          checkpointMismatch = true;
          const matches = await this.matchesPreviousTask(session, task).catch(() => {
            throw new WorkflowConflictError(
              "Checkpoint verification failed. Review the worktree before retrying.",
            );
          });
          if (!matches)
            throw new WorkflowConflictError(
              "Checkpoint mismatch. Review the last completed step and worktree before retrying or approving a new plan.",
            );
          checkpointMismatch = false;
          const result = await this.executeTask(
            session,
            task,
            orchestratorRunId,
            requested,
            controller.signal,
            requestOptions.harness2,
          );
          candidatesTried += result.candidatesTried;
          repairRounds += result.repairRounds;
          if (result.escalated) {
            escalations += 1;
          }
          const { handoffs, ...winner } = result.winner;
          this.store.updateTask(task.id, sessionId, "DONE", orchestratorRunId, {
            artifact: { ...result, winner },
            ...(winner.verifiedHead ? { verifiedHead: winner.verifiedHead } : {}),
            ...(winner.verifiedTree ? { promotedTree: winner.verifiedTree } : {}),
            ...(handoffs !== undefined
              ? { handoffs: { runId: winner.agentRunId, items: handoffs } }
              : {}),
          });
          completedTaskIds.push(task.id);
          this.store.finishAgentRun(orchestratorRunId, {
            status: "completed",
            wallTimeMs: Math.round(performance.now() - started),
          });
        } catch (error) {
          const message = errorMessage(error);
          if (profile === "harness2")
            candidatesTried += this.store
              .listAgentRuns(sessionId)
              .filter(
                (run) => run.parentRunId === orchestratorRunId && run.role === "coder",
              ).length;
          blockedTaskIds.push(task.id);
          this.store.updateTask(task.id, sessionId, "BLOCKED", orchestratorRunId, {
            checkpointMismatch,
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
    harnessOptions: ActRequest["harness2"],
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
    const strong = this.store.workExecution(session.id).strong;
    if (strong && !this.strongCoderAvailable())
      throw new WorkflowConflictError("選定的 coder_strong 路由已停用。");
    const coderDefinition: AgentDefinition = {
      ...baseCoderDefinition,
      bestOfN: resolvedBestOfN,
      ...(strong ? { modelRoute: "coder_strong" } : {}),
    };
    const coderProfile =
      this.model instanceof RoutedAgentModel
        ? this.model.profileForRoute(coderDefinition.modelRoute)
        : undefined;
    const baseRepairRounds =
      manifestOverrides.maxRepairRounds ?? coderProfile?.maxRepairRounds ?? this.maxRepairRounds;
    const effectiveMaxRepairRounds = ultracode ? Math.max(4, baseRepairRounds) : baseRepairRounds;
    const verifierDefinition = this.definitions.forRole("verifier", projectDefinitions);

    if (profile === "harness2") {
      const options = harness2OptionsSchema.parse({
        ...manifestOverrides.harness2,
        ...harnessOptions,
      });
      return this.refineTask(
        session,
        task,
        parentRunId,
        trialDefinition(coderDefinition),
        verifierDefinition,
        options,
        signal,
      );
    }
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

    const route = await this.toolRouter.route({
      definition: coderDefinition,
      objective: session.plan?.objective ?? task.title,
      taskTitle: task.title,
      verification:
        typeof task.artifact?.verification === "string" ? task.artifact.verification : null,
      steering: this.store.steeringIntent(session.id),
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
        await this.backend.rollbackTask(session.worktreePath, preTaskCheckpoint);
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
            // The enclosing handoff already contains the task, check and failure.
            taskTitle: "See objective and repairBrief.previousFailure",
          },
        );
        this.store.appendEvent(session.id, parentRunId, "CONTEXT_PROJECTED", {
          mode: "repair",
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
          task,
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
        if ([statusResult, diffBeforeApply].some((r) => r.timedOut || r.exitCode !== 0))
          throw new Error("Cannot inspect fast candidate worktree");
        const hasPendingChanges = !!(statusResult.stdout.trim() || diffBeforeApply.stdout.trim());

        let patch = "";
        const extractedArtifactPatch = tryExtractPatch(generated.result);
        // Like isolated candidates, review the actual edit. A final text diff
        // after a successful structured write is a summary, not a second write.
        const ignoredFinalPatch =
          !!extractedArtifactPatch &&
          hasPendingChanges &&
          generated.result.observations.some(
            (o) => o.ok && ["apply_patch", "ast_rewrite", "lsp_refactor"].includes(o.name),
          );
        if (extractedArtifactPatch && !ignoredFinalPatch) {
          this.store.markTaskEffect(task);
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
            await this.backend.rollbackTask(session.worktreePath, preTaskCheckpoint);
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

        this.store.markTaskEffect(task);
        const deliveryRepair = await this.repairDelivery(
          session,
          task,
          runId,
          session.worktreePath,
          preTaskCheckpoint.sha,
          generated.deliveryAllowed,
          hooks,
          signal,
        );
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
          onStopHooks,
          structuralDiff,
          verifierDefinition,
          signal,
        );
        // Verifier approval precedes Git hooks. A failed commit must yield
        // one failed receipt, never a transient successful coder result.
        let verifiedHead: string | undefined;
        if (verification.approved) {
          signal.throwIfAborted();
          verifiedHead = await this.commitVerified(
            session,
            task,
            checkpoint,
            runId,
            generated.result.artifact?.handoffs,
          );
        }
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
          ...(deliveryRepair ? { deliveryRepair } : {}),
          hooksPassed: hooks.every((hook) => !hook.result || hook.result.exitCode === 0),
          structuralDiff,
          ignoredFinalPatch,
          singleWorktree: true,
        });
        if (verification.approved) {
          const pending = this.store.listSteering(session.id, true);
          this.store.consumeSteering(pending.map((message) => message.id));
          return {
            ok: true,
            attempts,
            repairRounds,
            winner: {
              ...(verifiedHead ? { verifiedHead } : {}),
              handoffs: generated.result.artifact?.handoffs,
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
        // Never restore the old tree or enter a repair round after a Git
        // commit that may already have taken effect.
        if (this.store.pendingTaskEffect(parentRunId)?.eventType === "TASK_COMMIT_INTENT") {
          if ((await this.backend.headSha(session.worktreePath)) !== preTaskCheckpoint.parentSha)
            throw error;
          this.store.markTaskEffect(task);
        }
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
        if (
          signal.aborted ||
          error instanceof OutputLimitError ||
          /token budget exceeded/i.test(message)
        ) {
          await this.backend.rollbackTask(session.worktreePath, preTaskCheckpoint);
          throw error;
        }
        // Restore clean state before repair if patch/hook threw mid-mutation
        await this.backend.rollbackTask(session.worktreePath, preTaskCheckpoint);
      }
    }

    await this.backend.rollbackTask(session.worktreePath, preTaskCheckpoint);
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
    const explorerSummaries = await this.explore(
      session,
      task,
      parentRunId,
      explorerDefinition,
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
    this.store.markTaskEffect(task);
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
    const checkpoint = this.store.saveCheckpoint(
      await this.backend.createCheckpoint(session.worktreePath, session.id, "verified-promotion"),
      parentRunId,
    );
    signal.throwIfAborted();
    winner.verifiedHead = await this.commitVerified(
      session,
      task,
      checkpoint,
      winner.agentRunId,
      winner.handoffs,
    );
    const allPending = this.store.listSteering(session.id, true);
    this.store.consumeSteering(allPending.map((message) => message.id));
    return { winner, candidatesTried: attempts.length };
  }

  private async commitVerified(
    session: Session,
    task: TaskRecord,
    checkpoint: CheckpointRecord,
    coderId: string,
    handoffs: unknown,
  ) {
    const nonce = this.store.markTaskEffect(task, { checkpoint, coderId, handoffs });
    if (!nonce) throw new WorkflowConflictError("Missing task commit intent");
    const sha = await this.backend.commitWorktree(
      session.worktreePath,
      `scrapyard(task): ${task.title.slice(0, 120)}\n\nScrapyard-Receipt: ${nonce}`,
    );
    if (
      (await this.backend.verifyTaskCommit(
        session.repoPath,
        session.worktreePath,
        checkpoint,
        nonce,
      )) !== sha
    )
      throw new WorkflowConflictError("Committed tree differs from the verified checkpoint");
    return sha;
  }

  private escalatedCoderDefinition(definition: AgentDefinition): AgentDefinition {
    if (this.model instanceof RoutedAgentModel && this.model.hasRoute("coder_strong")) {
      return { ...definition, modelRoute: "coder_strong" };
    }
    return definition;
  }

  // Report configured routes without exposing a provider object or dispatching a model call.
  strongCoderAvailable() {
    return this.model instanceof RoutedAgentModel && this.model.hasRoute("coder_strong");
  }
  toolLimit(route: string) {
    return this.model instanceof RoutedAgentModel
      ? this.model.profileForRoute(route)?.maxTools
      : undefined;
  }
  modelRoutes(project: readonly AgentDefinition[] = []) {
    return this.definitions.list(project).map((definition) => ({
      agent: definition.name,
      route: definition.modelRoute,
      model: this.modelIdFor(definition),
      fallback: !(
        this.model instanceof RoutedAgentModel && this.model.hasRoute(definition.modelRoute)
      ),
    }));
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
          `${lens}, lane=${index + 1}`,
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
        task,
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

  private async refineTask(
    session: Session,
    task: TaskRecord,
    parent: string,
    coder: AgentDefinition,
    verifier: AgentDefinition,
    options: Harness2Options,
    signal: AbortSignal,
  ): Promise<TaskExecutionSummary> {
    this.policy.requireApplyPatch(this.store.getSession(session.id));
    const domain = taskDomain(task.title + " " + (session.plan?.objective ?? ""));
    const library = libraryKey(
      session.repoPath,
      domain,
      [this.modelIdFor(coder), this.modelIdFor(verifier)],
      options,
    );
    const base = this.store.saveCheckpoint(
      await this.backend.createCheckpoint(session.worktreePath, session.id, "harness2:reference"),
      parent,
    );
    const steering = this.store.listSteering(session.id, true).map((m) => m.id);
    return this.harness2.run<CandidateResult>({
      store: this.store,
      sessionId: session.id,
      parent,
      task: task.id,
      base: base.treeSha,
      library,
      domain,
      options,
      signal,
      execute: async (spec, index) => {
        await this.controls?.waitIfPaused(session.id, signal);
        this.policy.requireApplyPatch(this.store.getSession(session.id));
        const runId = this.store.createAgentRun({
          sessionId: session.id,
          role: "coder",
          modelId: this.modelIdFor(coder),
          parentRunId: parent,
          leaseDurationMs: LEASE_DURATION_MS,
        });
        const start = performance.now();
        const trial: { spec: HarnessTrial; baseRef: string; runId: string; outcome: TrialOutcome } =
          { spec, baseRef: base.sha, runId, outcome: "execution-error" };
        const candidate = await this.runCandidate(
          session,
          task,
          parent,
          coder,
          verifier,
          [],
          index,
          signal,
          trial,
        );
        const usage = this.store.harnessTrialUsage(runId);
        return {
          runId,
          outcome: trial.outcome,
          output: candidate?.approved ? candidate : null,
          ...usage,
          ms: Math.round(performance.now() - start),
          digest: candidate ? createHash("sha256").update(candidate.diff).digest("hex") : null,
        };
      },
      promote: async (winner) => {
        await this.controls?.waitIfPaused(session.id, signal);
        signal.throwIfAborted();
        if (!winner.verifiedTree) throw new Error("Missing verified Harness² tree");
        if (
          JSON.stringify(this.store.listSteering(session.id, true).map((m) => m.id)) !==
          JSON.stringify(steering)
        )
          throw new WorkflowConflictError(
            "Steering changed during Harness² trials. Run the task again.",
          );
        this.store.markTaskEffect(task);
        const result = await this.workflow.applyPatch(session.id, winner.diff, {
          baseTree: base.treeSha,
          resultTree: winner.verifiedTree,
          signal,
        });
        if (!result.ok) throw new Error(result.error ?? "Harness² promotion failed");
        winner.verifiedHead = base.parentSha;
        this.store.consumeSteering(steering);
      },
    });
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
    trial?: { spec: HarnessTrial; baseRef: string; runId: string; outcome: TrialOutcome },
  ): Promise<CandidateAttempt> {
    const runId =
      trial?.runId ??
      this.store.createAgentRun({
        sessionId: session.id,
        role: "coder",
        modelId: this.modelIdFor(definition),
        parentRunId,
        leaseDurationMs: LEASE_DURATION_MS,
      });
    const worktreeId = `${session.id}-candidate-${runId}`;
    const unguard = trial ? this.workflow.guardHarnessTrial(runId) : undefined;
    const started = performance.now();
    const hooks: HookRunResult[] = [];
    let worktreePath: string | undefined;
    let generatedUsage:
      | { promptTokens: number; cachedTokens: number; completionTokens: number }
      | undefined;
    try {
      const baseRef = trial?.baseRef ?? (await this.backend.headSha(session.worktreePath));
      const checkout = await this.backend.createWorktree(session.repoPath, worktreeId, baseRef);
      worktreePath = checkout;
      this.store.updateAgentRunWorktree(runId, worktreePath);
      this.store.appendEvent(session.id, runId, "SUBAGENT_DISPATCHED", {
        definition: definition.name,
        role: "coder",
        attempt: index + 1,
        taskId: task.id,
        ...(explorerSummaries.length
          ? { explorerRunIds: explorerSummaries.map((item) => item.agentRunId) }
          : {}),
        worktreePath,
      });
      const generated = await this.runKernel(
        task,
        session,
        runId,
        worktreePath,
        definition,
        {
          taskTitle: task.title,
          verification: task.artifact?.verification ?? null,
          explorerSummaries,
          candidate: index + 1,
          ...(trial ? { harness2: trial.spec } : {}),
        },
        signal,
        trial ? { trial: trial.spec } : {},
      );
      generatedUsage = generated.usage;
      const statusResult = await this.backend.runCommand(worktreePath, [
        "git",
        "status",
        "--porcelain",
      ]);
      if (statusResult.exitCode !== 0) throw new Error("Cannot inspect candidate worktree");
      const mutatedViaTools = statusResult.exitCode === 0 && statusResult.stdout.trim().length > 0;
      let patch = "";
      if (!mutatedViaTools && trial) {
        if (
          !definition.toolNames.includes("apply_patch") ||
          !definition.toolGroups.includes("filesystem")
        )
          throw new Error("Candidate patch outside agent scope");
        patch = extractPatch(generated.result);
        this.store.markTaskEffect(task);
        const result = await this.workflow.applyPatchForRun(session.id, runId, worktreePath, patch);
        if (!result.ok) throw new Error(result.error ?? "Isolated candidate patch failed");
        hooks.push(...result.hooks);
      } else if (!mutatedViaTools) {
        patch = extractPatch(generated.result);
        this.policy.validatePatch(patch);
        this.store.markTaskEffect(task);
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
      this.store.markTaskEffect(task);
      const deliveryRepair = await this.repairDelivery(
        session,
        task,
        runId,
        worktreePath,
        baseRef,
        generated.deliveryAllowed,
        hooks,
        signal,
      );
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
      if (mutatedViaTools || trial || deliveryRepair) {
        if (trial) this.policy.validateTrialPatch(diffResult.stdout);
        else this.policy.validatePatch(diffResult.stdout);
        patch = diffResult.stdout;
      }
      const structuralDiff: StructuralDiffReport = this.structuralDiff
        ? await this.structuralDiff.compareWorktree(
            worktreePath,
            checkpoint.parentSha,
            checkpoint.sha,
          )
        : emptyStructuralDiff(checkpoint.parentSha);
      if (trial) {
        if (!this.diagnostics || !structuralDiff.files.length)
          throw new Error("Harness² requires diagnostic evidence and a nonempty change");
        this.diagnostics.clear(checkout);
        this.diagnostics.clear(session.worktreePath);
        for (const { file } of structuralDiff.files) {
          const scope = {
            sessionId: session.id,
            agentRunId: parentRunId,
            role: definition.role,
            groups: definition.toolGroups,
          };
          const request = { scope: "file", filePath: file, severity: "error" } as const;
          const before = await this.diagnostics.snapshot(scope, request);
          const after = await this.diagnostics.snapshot({ ...scope, agentRunId: runId }, request);
          if (this.diagnostics.diff(before, after).length)
            throw new Error("Harness² diagnostic delta rejected candidate");
        }
      }
      const mergeInputs = await Promise.all(
        structuralDiff.files.map(async (file) => {
          const base = await this.backend.runCommand(checkout, [
            "git",
            "show",
            `${checkpoint.parentSha}:${file.file}`,
          ]);
          const candidate = await this.backend.runCommand(checkout, [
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
        onStopHooks,
        structuralDiff,
        verifierDefinition,
        signal,
        !!trial,
      );
      if (trial) trial.outcome = verification.approved ? "approved" : "verifier-rejected";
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
        ...(deliveryRepair ? { deliveryRepair } : {}),
        hooksPassed: hooks.every((hook) => !hook.result || hook.result.exitCode === 0),
        structuralDiff,
      });
      return {
        agentRunId: runId,
        worktreePath,
        ...(trial
          ? { verifiedTree: checkpoint.treeSha }
          : { handoffs: generated.result.artifact?.handoffs }),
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
      if (trial) {
        const message = errorMessage(error);
        trial.outcome = signal.aborted
          ? "cancelled"
          : /token budget exceeded/i.test(message)
            ? "budget"
            : /diagnostic delta/i.test(message)
              ? "diagnostics"
              : /did not contain an apply_patch|patch cannot be empty/.test(message)
                ? "no-edit"
                : error instanceof Error && error.name === "HookError"
                  ? "hook"
                  : "execution-error";
      }
      this.store.finishAgentRun(runId, {
        status: "failed",
        wallTimeMs: Math.round(performance.now() - started),
        ...generatedUsage,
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
      unguard?.();
      if (worktreePath) {
        if (trial) this.diagnostics?.clear(worktreePath);
        await this.backend.removeWorktree(session.repoPath, worktreePath);
      }
    }
  }

  private async mergeCandidateChanges(
    session: Session,
    candidate: CandidateResult,
  ): Promise<string> {
    const patches: string[] = [];
    for (const input of candidate.mergeInputs) {
      if (!isScriptFile(input.file)) {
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

  private async repairDelivery(
    session: Session,
    task: TaskRecord,
    runId: string,
    root: string,
    base: string,
    enabled: () => boolean,
    hooks: HookRunResult[],
    signal: AbortSignal,
  ) {
    if (
      !this.deliveryImports ||
      !enabled() ||
      !this.diagnostics ||
      this.store.contextPolicy(session.id).minimal
    )
      return;
    signal.throwIfAborted();
    const proposal = await proposeDeliveryImport(this.backend, this.policy, root, base);
    if (!proposal) return;
    await this.controls?.waitIfPaused(session.id, signal);
    signal.throwIfAborted();
    if (!enabled() || this.store.contextPolicy(session.id).minimal) return;
    this.store.markTaskEffect(task);
    const result = await this.workflow.applyPatchForRun(session.id, runId, root, proposal.patch);
    hooks.push(...result.hooks);
    if (!result.ok) throw Error("Pre-delivery correction rejected by edit gates");
    this.diagnostics.clear(root);
    const check = await this.diagnostics.snapshot(
      { sessionId: session.id, agentRunId: runId, role: "coder", groups: ["lsp"] },
      { scope: "file", filePath: proposal.file, severity: "error" },
    );
    if (
      check.diagnostics.length ||
      (await fs.readFile(path.join(root, proposal.file), "utf8")) !== proposal.fixed
    )
      throw Error("Pre-delivery correction failed post-write validation");
    return { kind: "existing-named-import", diagnostic: 2304, count: 1 };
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
    isolatedReview = false,
  ): Promise<{ approved: boolean; reason: string }> {
    const definition = isolatedReview ? trialDefinition(verifierDefinition) : verifierDefinition;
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
        task,
        session,
        runId,
        worktreePath,
        definition,
        {
          taskTitle: task.title,
          verification: task.artifact?.verification ?? null,
          rawDiffBytes: Buffer.byteLength(diff),
          rawDiffFingerprint: createHash("sha256").update(diff).digest("hex"),
          hookResults: reviewChecks(hooks),
          structuralDiff,
        },
        signal,
        {
          review: reviewPatch(diff, structuralDiff, this.policy),
          reviewRole: isolatedReview ? verifierDefinition : undefined,
        },
      );
      const approved =
        generation.result.artifact?.approved === true &&
        generation.result.artifact.needsInspection === undefined &&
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
    task: TaskRecord,
    session: Session,
    runId: string,
    worktreePath: string,
    definition: AgentDefinition,
    artifacts: Record<string, unknown>,
    signal: AbortSignal,
    {
      trial,
      review: patchForReview,
      reviewRole,
    }: {
      trial?: HarnessTrial;
      review?: string | undefined;
      reviewRole?: AgentDefinition | undefined;
    } = {},
  ): Promise<{
    result: KernelResult;
    deliveryAllowed: () => boolean;
    usage: {
      promptTokens: number;
      cachedTokens: number;
      completionTokens: number;
    };
  }> {
    const taskTitle = String(artifacts.taskTitle ?? session.plan?.objective ?? "execute task");
    const routeDecision = await this.toolRouter.route({
      definition: reviewRole ?? definition,
      objective: session.plan?.objective ?? taskTitle,
      taskTitle,
      verification: typeof artifacts.verification === "string" ? artifacts.verification : null,
      steering: this.store.steeringIntent(session.id),
      githubEnabled: this.githubEnabled,
      hasMcpServers: this.hasMcpServers,
    });
    const runPolicy = this.store.contextPolicy(session.id);
    const routedToolNames = runPolicy.minimal
      ? routeDecision.toolNames.filter(minimalTool)
      : routeDecision.toolNames;
    const scope: ToolScope = {
      sessionId: session.id,
      agentRunId: runId,
      role: definition.role,
      groups: definition.toolGroups,
      toolNames: routedToolNames,
    };
    // A trial verifier can see an already authorized, immutable checkpoint.
    // Its execution scope never acquires Git, shell, MCP or installation tools.
    const reviewRights = reviewRole
      ? this.scopeAgentTools(
          {
            ...scope,
            toolNames: routedToolNames.filter(
              (n) => n === "git.diff" || n === "filesystem.read_file",
            ),
          },
          routeDecision.signals,
        )
      : undefined;
    const tools = this.scopeAgentTools(
      reviewRole
        ? { ...scope, toolNames: routedToolNames.filter((n) => definition.toolNames.includes(n)) }
        : scope,
      routeDecision.signals,
      definition.toolNames,
    );
    const manifestOverrides = await loadRuntimeManifestOverrides(worktreePath);
    const routeProfile =
      this.model instanceof RoutedAgentModel
        ? this.model.profileForRoute(definition.modelRoute)
        : undefined;
    const style =
      runPolicy.editor && runPolicy.editor !== "auto" ? runPolicy.editor : routeProfile?.patchStyle;
    const budget = contextBudget({
      contextWindow: routeProfile?.contextWindow ?? this.contextOptions.contextWindow,
      reserveTokens: routeProfile?.reserveTokens ?? this.contextOptions.reserveTokens,
      keepRecentTokens: routeProfile?.keepRecentTokens ?? this.contextOptions.keepRecentTokens,
      triggerRatio:
        manifestOverrides.compactionTriggerRatio ??
        routeProfile?.compactionTriggerRatio ??
        this.contextOptions.triggerRatio ??
        defaultContextBudget.triggerRatio,
    });
    const ledger = new RunUsage(this.store, session.id, runId, this.maxTokensPerSession);
    const usage = ledger.total;
    const selectedModel =
      this.model instanceof RoutedAgentModel
        ? this.model.modelForRoute(definition.modelRoute)
        : this.model;
    const review =
      this.contextReview &&
      this.store.contextPolicy(session.id).review &&
      selectedModel instanceof OpenAICompatibleAgentModel
        ? new RunReview(
            this.store,
            scope,
            selectedModel,
            (amount) =>
              this.maxTokensPerSession === undefined ||
              ledger.spent() + amount <= this.maxTokensPerSession,
            signal,
            routeProfile?.reviewModel,
          )
        : undefined;
    if (!this.contextManagement && manifestOverrides.contextManagement)
      throw new WorkflowConflictError("context_management requires the scrapyard-context plugin");
    const skillSteering = new Map<number, string>();
    const context = new RunContext(this.store, scope, definition, this.codec, {
      skillSteering,
      skillCatalog: () => this.skills.catalog(worktreePath),
      freezePrefix: manifestOverrides.freezePrefix ?? true,
      ...(this.contextManagement
        ? {
            management: {
              ...this.contextManagement,
              ...manifestOverrides.contextManagement,
              refinement: {
                ...this.contextManagement.refinement,
                ...manifestOverrides.contextManagement?.refinement,
              },
            },
          }
        : {}),
      ...(selectedModel instanceof OpenAICompatibleAgentModel &&
      routeProfile?.tokenizer === "llama-cpp"
        ? {
            measure: (messages, tools, candidate) =>
              selectedModel.countPrompt(messages, tools, candidate, signal),
          }
        : {}),
      ...(review ? { review } : {}),
      budget,
      softLimit: Math.min(
        manifestOverrides.sweetSpotTokens ?? budget.contextWindow,
        Math.floor(budget.contextWindow * (manifestOverrides.softRatio ?? 1)),
      ),
      pruneAfter:
        manifestOverrides.pruneAfter ?? this.codec.config.workingMemory?.pruneAfterTurns ?? 3,
      triggerChars: this.compactionTriggerChars,
      project: () =>
        projectWorkingState(worktreePath, this.backend, this.structuralDiff, {
          taskTitle: "See objective and verification in the task handoff",
        }),
    });

    const downstream =
      definition.role === "coder" && !trial
        ? this.store
            .listTasks(session.id)
            .filter(
              (n) => n.dependencies?.includes(task.id) && n.status === "PENDING" && !n.attempt,
            )
            .map(({ id, title }) => ({ taskId: id, title }))
        : [];
    const plannedGuidance = this.store
      .workflowInbox(session.id)
      .notes.filter(
        (n) =>
          n.taskId === task.id &&
          (!n.retryFor || n.retryFor === task.attempt) &&
          !n.withdrawn &&
          (n.audience === "all" || n.audience === definition.role),
      )
      .map(({ id, author, text }) => ({ id, author, text }));
    const objective =
      !trial && (definition.role === "coder" || definition.role === "verifier")
        ? approvedObjective(session.plan, taskTitle)
        : undefined;
    const candidate =
      definition.role === "coder" &&
      artifacts.executionTier === "tier-1-fast" &&
      !trial &&
      !plannedGuidance.length &&
      !routeDecision.activatedBundles.length &&
      routeDecision.recommendedProfile !== "thorough" &&
      selectedModel instanceof OpenAICompatibleAgentModel &&
      (!style || style === "auto") &&
      objective
        ? focusedPath(
            objective,
            taskTitle,
            typeof artifacts.verification === "string" ? artifacts.verification : "",
            this.policy,
          )
        : undefined;
    const baseline = candidate
      ? await taskEnvironment(this.store.database, session, () =>
          this.backend.headSha(worktreePath),
        )
      : undefined;
    const focus =
      candidate &&
      (!baseline || baseline === "baseline-passed") &&
      (await smallSource(worktreePath, candidate))
        ? candidate
        : undefined;
    let acknowledged = false;
    const seenSteeringIds = new Set<string>();

    let stepNumber = 0;
    const stepModel: StepModel = {
      next: async (turn, stepSignal) => {
        stepNumber++;
        ledger.beforeRequest();
        const controlState = this.controls?.getState(session.id);
        const answerNow = this.controls?.consumeAnswerNow(session.id);
        const controlArtifacts: Record<string, unknown> = {
          ...(style && style !== "auto" && style !== "whole-file"
            ? { preferredPatchStyle: style }
            : {}),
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
        const input = {
          ...turn,
          artifacts: {
            ...turn.artifacts,
            ...controlArtifacts,
          },
        };
        this.store.renewAgentRunLease(runId, LEASE_DURATION_MS);
        const descriptors = tools.descriptors();
        const eligible = routeProfile?.maxTools
          ? descriptors.slice(0, routeProfile.maxTools)
          : descriptors;
        const phase = editPhase(focus, input, eligible);
        if (phase?.stage === "read" && focus) {
          const actual = tools.recordSelection(phase.tools, {
            step: stepNumber,
            phase: phase.tools,
            limit: routeProfile?.maxTools,
            routed: routeDecision.toolNames,
          });
          if (actual.length !== 1)
            throw new WorkflowConflictError("Focused read permission changed");
          return {
            type: "tool",
            call: {
              id: randomUUID(),
              name: "filesystem.read_file",
              group: "filesystem",
              arguments: { path: focus },
            },
          };
        }
        const visible = trial
          ? trialTools(trial, descriptors, turn.observations)
          : (phase?.tools ?? descriptors);
        const selected = routeProfile?.maxTools ? visible.slice(0, routeProfile.maxTools) : visible;
        if (
          definition.role === "coder" &&
          (trial ||
            artifacts.executionTier === "tier-1-fast" ||
            artifacts.executionTier === "tier-2-self-repair") &&
          !answerNow?.requested &&
          (!style || style === "auto") &&
          selected.some((tool) => tool.name === "apply_patch")
        )
          input.artifacts.editGuidance =
            "Stay with the files named by the task. Do not guess other paths. For a small update, read the target once, " +
            'then call apply_patch with the exact same filePath, action "update" and patch in this format:\n' +
            "<<<<<<< SEARCH\noriginal lines\n=======\nnew lines\n>>>>>>> REPLACE\n" +
            "Omit the line numbers and | column from read_symbol. Use exact source text. Do not replay a successful edit. Verify with available tools. Finish with a short summary without a diff. Report any missing checks.";
        const canReplace =
          style === "whole-file" &&
          !trial &&
          !answerNow?.requested &&
          definition.role === "coder" &&
          ["apply_patch", "filesystem.read_file"].every((name) =>
            selected.some((t) => t.name === name),
          );
        if (canReplace)
          Object.assign(input.artifacts, {
            preferredPatchStyle: "whole-file",
            replacement:
              "After a full read of a small existing LF text file, suggest exactly one change as final artifact.replacement={filePath,content} including final newline. Wait for apply_patch result before finishing. Use native patch for other edits.",
          });
        // A short, authorized checkpoint diff can be judged before spending
        // requests reading the same files. Never put it into the event store.
        const evidence =
          definition.role === "verifier" &&
          !answerNow?.requested &&
          (reviewRights
            ? selected.some((t) => t.name === "filesystem.read_file" && t.readOnly) &&
              canReviewPatch(reviewRights.descriptors())
            : canReviewPatch(selected))
            ? patchForReview
            : undefined;
        // Start with a decision on complete evidence. Inspection still uses
        // the restricted trial scope, even after a context retry.
        const firstReview =
          !!evidence &&
          (!!reviewRole || worktreePath === session.worktreePath) &&
          turn.observations.length === 0;
        const generate = async (emergency: boolean, decide: boolean, includePatch = true) => {
          const offered = decide ? [] : selected;
          const withEvidence =
            evidence && includePatch && !emergency
              ? {
                  ...input,
                  artifacts: {
                    ...input.artifacts,
                    candidatePatch: evidence,
                    ...(decide ? { checkpointReview: true } : {}),
                  },
                }
              : input;
          const candidate = await context.prepare(withEvidence, offered, emergency);
          stepSignal?.throwIfAborted();
          if (
            withEvidence !== input &&
            (this.store.contextPolicy(session.id).minimal ||
              !canReviewPatch((reviewRights ?? tools).descriptors()))
          )
            throw new WorkflowConflictError("Review access changed during preparation");
          const submitted = tools.recordSelection(offered, {
            step: stepNumber,
            phase: decide ? [] : visible,
            limit: routeProfile?.maxTools,
            routed: routeDecision.toolNames,
          });
          ledger.promptMeter = context.delivered(candidate);
          return ledger.measure(() =>
            this.model.step(
              definition,
              candidate,
              submitted,
              stepSignal,
              (rejection) => ledger.recordRejection(definition.role, rejection),
              ledger,
            ),
          );
        };
        let canEscalate = firstReview;
        const request = async (decide: boolean): Promise<AgentStepGeneration> => {
          try {
            return await generate(false, decide);
          } catch (error) {
            if (stepSignal?.aborted) throw error;
            if (
              evidence &&
              (error instanceof ContextOverflowError || error instanceof ContextCapacityError)
            ) {
              // Retry without the optional diff, never a tool execution or a verdict.
              canEscalate = false;
              return generate(false, false, false);
            }
            if (!(error instanceof ContextOverflowError)) throw error;
            return generate(true, false);
          }
        };
        let generation = await request(firstReview);
        // The first successful provider response acknowledges this run's immutable input.
        if (!acknowledged && plannedGuidance.length) {
          this.store.appendEvent(session.id, runId, "WORKFLOW_RECEIPT", {
            ids: plannedGuidance.map((n) => n.id),
            taskId: task.id,
            attempt: task.attempt,
            role: definition.role,
          });
          acknowledged = true;
        }
        const recordUsage = (sample: AgentStepGeneration) => {
          const meter = context.observeUsage(
            sample.singlePromptTokens,
            sample.singleCachedTokens,
            sample.firstDeltaMs,
          );
          this.store.appendEvent(session.id, runId, "LEASE_RENEWED", {
            leaseDurationMs: LEASE_DURATION_MS,
            ...(meter ? { contextMeter: meter } : {}),
            promptTokens: sample.promptTokens,
            cachedTokens: sample.cachedTokens,
          });
        };
        recordUsage(generation);
        const decision = generation.step.type === "final" ? generation.step.artifact : null;
        if (
          canEscalate &&
          decision?.needsInspection === true &&
          decision.approved === undefined &&
          decision.failedChecks === undefined
        ) {
          // One explicit escalation, on the same ledger and role. An actual
          // rejection must never solicit a second verdict.
          await this.controls?.waitIfPaused(session.id, signal);
          generation = await request(false);
          recordUsage(generation);
        }
        if (trial && visible !== descriptors) {
          const step = generation.step;
          if (step.type === "tool") {
            const batch = step.calls?.length ? step.calls : [step.call];
            if (batch.some((c) => !visible.some((d) => d.name === c.name)))
              throw new Error("Tool outside current Harness² phase");
          } else if (
            !turn.observations.some(
              (o) => o.ok && ["apply_patch", "lsp_refactor", "ast_rewrite"].includes(o.name),
            )
          ) {
            throw new Error("Harness² requires the selected tool phase before an edit");
          }
        }
        const step = generation.step;
        if (step.type === "final" && step.artifact?.replacement !== undefined) {
          if (
            !canReplace ||
            step.artifact.patch !== undefined ||
            /^diff --git /m.test(step.content)
          )
            throw new Error("Replacement is unavailable for this phase or mixed edit");
          return replacementStep(worktreePath, step.artifact.replacement, turn.observations);
        }
        return step;
      },
    };
    try {
      const result = await new MicroKernel(
        stepModel,
        {
          has: (name) => tools.has(name),
          isReadOnly: (name) => tools.isReadOnly?.(name) === true,
          execute: (call, turn) => {
            if (!tools.isReadOnly?.(call.name)) this.store.markTaskEffect(task);
            return tools.execute(call, turn);
          },
        },
        {
          maxSteps: 16,
          signal,
          onStep: tools.recordRequests,
          onToolSuccess: (tool) => {
            this.store.appendEvent(session.id, runId, "PLUGIN_TOOL_SUCCEEDED", { tool });
          },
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
              .pendingSteering(session.id)
              .filter((item) => !seenSteeringIds.has(item.id));
            if (pendingSteering.length === 0) {
              return undefined;
            }
            for (const item of pendingSteering) {
              seenSteeringIds.add(item.id);
              if (item.name !== null) skillSteering.set(seenSteeringIds.size - 1, item.content);
            }
            return pendingSteering.map((item) => item.content);
          },
        },
      ).run({
        sessionId: session.id,
        agentRunId: runId,
        objective: taskTitle,
        systemPrompt: definition.systemPrompt,
        artifacts: {
          ...artifacts,
          ...(objective ? { approvedObjective: objective } : {}),
          ...(baseline ? { projectEnvironment: baseline } : {}),
          ...(downstream.length
            ? {
                downstream,
                handoffPolicy:
                  'Optional final JSON {"type":"final","content":"summary","artifact":{"handoffs":[{"taskId":"downstream id","audience":"coder","text":"advice"}]}}. Preserve any required patch. Only direct downstream IDs, up to 4 notes of 800 characters for coder, explorer or verifier. No secrets, approvals or commands.',
              }
            : {}),
          ...(plannedGuidance.length
            ? {
                plannedGuidance,
                guidancePolicy:
                  "Task-local advisory context only. No permissions, approvals or overrides.",
              }
            : {}),
          ...(definition.role === "coder" ? { requiresWorkspaceEdit: true } : {}),
          projectInstructions: this.instructions.load(worktreePath).content,
        },
      });
      const deliveryAllowed = () =>
        definition.role === "coder" &&
        definition.toolGroups.includes("lsp") &&
        tools.has("lsp_refactor") &&
        tools.has("apply_patch") &&
        tools.has("filesystem.read_file") &&
        !routeDecision.signals.some((s) => s.intent === "change" && s.negative) &&
        ![session.plan?.objective ?? "", taskTitle, ...this.store.steeringIntent(session.id)].some(
          (t) =>
            /(?:不要|禁止|不改|不得|勿|avoid|do not|never|don't).{0,45}(?:匯入|引入|import)/iu.test(
              t,
            ),
        );
      return { result, usage, deliveryAllowed };
    } finally {
      review?.close();
    }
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
