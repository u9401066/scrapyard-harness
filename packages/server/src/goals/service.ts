import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { MicroKernel, type StepModel } from "@scrapyard/kernel";
import type { ToolScope } from "@scrapyard/plugins";
import type {
  AgentDefinition,
  ApplyGoalOptionsRequest,
  GoalInspectInput,
  GoalOptionGroup,
  GoalOptionSet,
  GoalProposeRevisionInput,
  GoalRevisionOp,
  GoalVerifyInput,
  ProposeGoalOptionsInput,
  ReviseGoalsRequest,
  SetGoalsRequest,
  SubGoal,
} from "@scrapyard/protocol";
import { activationSignals } from "../agents/activation.js";
import type { AgentDefinitionRegistry } from "../agents/definitions.js";
import { minimalTool } from "../agents/tool-router.js";
import type { InteractiveApprovalGate } from "../approvals/gate.js";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import type { StructuralDiffService } from "../code-review/structural-diff.js";
import { WorkflowConflictError } from "../errors.js";
import { RoutedAgentModel } from "../model/router.js";
import type { AgentModel } from "../model/types.js";
import { RunUsage } from "../model/usage.js";
import type { ScopeAgentTools } from "../plugins/integration-access.js";
import type { EventStore } from "../store/event-store.js";

export type SubGoalVerificationResult = {
  goalId: string;
  title: string;
  verifierAgent: string;
  approved: boolean;
  staleGoal: boolean;
  reason: string;
  suggestedRevision?: string;
};

export type GoalOptionSetResolution = {
  optionSet: GoalOptionSet;
  applied: boolean;
  autoSelected: boolean;
  goals: SubGoal[];
};

type PendingOptionSetWaiter = {
  resolve: (result: GoalOptionSetResolution) => void;
  reject: (error: Error) => void;
};

/**
 * Living Multi-Goal Mode service:
 * - holds multiple concurrent, simplified sub-goals per session
 * - supports bidirectional user AND autonomous agent goal revisions with full audit lineage
 * - supports structured Goal Option Groups (GoalOptionSet) for batch user calibration with
 *   interactive pause and 24/7 timeout auto-selection of recommended options
 * - pauses scope-changing agent revisions (`supersede`) for remote approval via InteractiveApprovalGate
 * - dispatches independent specialist verifier agents per sub-goal in parallel
 * - detects stale/obsolete goals during verification and emits GOAL_REVISION_PROPOSED
 */
export class LivingGoalService {
  private readonly pendingOptionSets = new Map<string, PendingOptionSetWaiter>();

  constructor(
    private readonly store: EventStore,
    private readonly backend: GitWorktreeBackend,
    private readonly definitions: AgentDefinitionRegistry,
    private readonly scopeAgentTools: ScopeAgentTools,
    private readonly model: AgentModel,
    private readonly structuralDiff: StructuralDiffService | null,
    private readonly approvals: InteractiveApprovalGate,
    private readonly maxTokensPerSession?: number,
  ) {}

  listGoals(sessionId: string, includeSuperseded = true): SubGoal[] {
    this.store.getSession(sessionId);
    const goals = this.store.listGoals(sessionId);
    return includeSuperseded ? goals : goals.filter((goal) => goal.status !== "SUPERSEDED");
  }

  listOptionSets(sessionId: string, onlyOpen = false): GoalOptionSet[] {
    this.store.getSession(sessionId);
    return this.store.listGoalOptionSets(sessionId, onlyOpen);
  }

  inspect(
    scope: ToolScope,
    input: GoalInspectInput,
  ): {
    sessionId: string;
    activeCount: number;
    verifiedCount: number;
    openOptionSetsCount: number;
    goals: SubGoal[];
    openOptionSets: GoalOptionSet[];
  } {
    const goals = this.listGoals(scope.sessionId, input.includeSuperseded);
    const openOptionSets = this.listOptionSets(scope.sessionId, true);
    return {
      sessionId: scope.sessionId,
      activeCount: goals.filter((g) => g.status === "ACTIVE" || g.status === "IN_PROGRESS").length,
      verifiedCount: goals.filter((g) => g.status === "VERIFIED").length,
      openOptionSetsCount: openOptionSets.length,
      goals,
      openOptionSets,
    };
  }

  /**
   * Publishes a structured GoalOptionSet (multiple single/multi-choice option groups)
   * so the user can batch-select and fine-tune living goals in one round-trip.
   * When `waitForSelection` is true, pauses interactively until user submission, or
   * auto-applies `recommended` options on timeout so 24/7 unattended loops never stall.
   */
  async proposeOptionSet(
    sessionId: string,
    agentRunId: string,
    proposedBy: GoalOptionSet["proposedBy"],
    input: ProposeGoalOptionsInput,
    options: { signal?: AbortSignal } = {},
  ): Promise<GoalOptionSetResolution> {
    this.store.getSession(sessionId);
    validateOptionGroups(input.groups);

    const optionSet: GoalOptionSet = {
      id: randomUUID(),
      sessionId,
      title: input.title,
      summary: input.summary,
      proposedBy,
      groups: input.groups,
      status: "open",
      selectedOptions: null,
      customNotes: null,
      autoSelected: false,
      createdAt: Date.now(),
      resolvedAt: null,
    };
    this.store.upsertGoalOptionSet(optionSet);
    this.store.appendEvent(sessionId, agentRunId, "GOAL_OPTIONS_PROPOSED", {
      optionSetId: optionSet.id,
      title: optionSet.title,
      proposedBy,
      groupCount: optionSet.groups.length,
      waitForSelection: input.waitForSelection,
    });

    if (!input.waitForSelection) {
      return {
        optionSet,
        applied: false,
        autoSelected: false,
        goals: this.store.listGoals(sessionId),
      };
    }

    return new Promise<GoalOptionSetResolution>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        this.pendingOptionSets.delete(optionSet.id);
      };

      const timer = setTimeout(() => {
        if (!this.pendingOptionSets.has(optionSet.id)) {
          return;
        }
        cleanup();
        if (!input.autoSelectRecommendedOnTimeout) {
          resolve({
            optionSet: this.store.getGoalOptionSet(sessionId, optionSet.id),
            applied: false,
            autoSelected: false,
            goals: this.store.listGoals(sessionId),
          });
          return;
        }
        try {
          const selections = buildRecommendedSelections(optionSet.groups);
          const applied = this.applyOptionSet(
            sessionId,
            optionSet.id,
            {
              selections,
              customNotes: {},
              extraGoals: [],
              reason: `Auto-selected recommended goal options for "${optionSet.title}" after interactive timeout`,
              syncTasks: true,
            },
            { autoSelected: true },
          );
          resolve(applied);
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      }, input.timeoutMs);
      timer.unref();

      const onAbort = () => {
        if (!this.pendingOptionSets.has(optionSet.id)) {
          return;
        }
        cleanup();
        reject(new Error("goal option set selection cancelled"));
      };

      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener("abort", onAbort, { once: true });

      this.pendingOptionSets.set(optionSet.id, {
        resolve: (result) => {
          cleanup();
          resolve(result);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
      });
    });
  }

  /**
   * Validates and atomically compiles a user's (or 24/7 fallback's) batch selection
   * + per-group custom fine-tune notes + extraGoals into living goal revisions.
   */
  applyOptionSet(
    sessionId: string,
    optionSetId: string,
    request: ApplyGoalOptionsRequest,
    options: { autoSelected?: boolean } = {},
  ): GoalOptionSetResolution {
    this.store.getSession(sessionId);
    const optionSet = this.store.getGoalOptionSet(sessionId, optionSetId);
    if (optionSet.status !== "open") {
      throw new WorkflowConflictError(
        `goal option set ${JSON.stringify(optionSetId)} is already ${optionSet.status}`,
      );
    }

    const groupById = new Map(optionSet.groups.map((group) => [group.id, group]));
    for (const groupId of Object.keys(request.selections)) {
      if (!groupById.has(groupId)) {
        throw new WorkflowConflictError(
          `unknown option group ${JSON.stringify(groupId)} in option set ${JSON.stringify(optionSetId)}`,
        );
      }
    }

    const normalizedSelections: Record<string, string[]> = {};
    const normalizedNotes: Record<string, string> = {};
    const compiledOperations: GoalRevisionOp[] = [];

    for (const group of optionSet.groups) {
      const rawSelected = request.selections[group.id] ?? [];
      const uniqueSelected = [...new Set(rawSelected)];
      if (group.required && uniqueSelected.length === 0) {
        throw new WorkflowConflictError(
          `option group ${JSON.stringify(group.title)} requires at least one selection`,
        );
      }
      if (group.selectionMode === "single" && uniqueSelected.length > 1) {
        throw new WorkflowConflictError(
          `option group ${JSON.stringify(group.title)} only allows a single selection`,
        );
      }
      const optionById = new Map(group.options.map((opt) => [opt.id, opt]));
      const note =
        group.allowCustomNote && typeof request.customNotes[group.id] === "string"
          ? request.customNotes[group.id]?.trim()
          : "";
      if (note) {
        normalizedNotes[group.id] = note;
      }
      normalizedSelections[group.id] = uniqueSelected;

      for (const optionId of uniqueSelected) {
        const option = optionById.get(optionId);
        if (!option) {
          throw new WorkflowConflictError(
            `unknown option ${JSON.stringify(optionId)} in group ${JSON.stringify(group.id)}`,
          );
        }
        for (const op of option.operations) {
          compiledOperations.push(note ? attachFineTuneNote(op, group.title, note) : op);
        }
      }
    }

    for (const extraGoal of request.extraGoals) {
      compiledOperations.push({ op: "add", goal: extraGoal });
    }

    const autoSelected = options.autoSelected === true;
    const reason =
      request.reason?.trim() ||
      `Applied structured goal option set "${optionSet.title}" (${autoSelected ? "auto-selected recommended" : "user batch fine-tune"})`;

    const updatedGoals =
      compiledOperations.length > 0
        ? this.reviseGoals(sessionId, {
            operations: compiledOperations,
            reason,
            authoredBy: autoSelected ? "agent" : "user",
            syncTasks: request.syncTasks,
          })
        : this.store.listGoals(sessionId);

    const resolvedSet: GoalOptionSet = {
      ...optionSet,
      status: "applied",
      selectedOptions: normalizedSelections,
      customNotes: normalizedNotes,
      autoSelected,
      resolvedAt: Date.now(),
    };
    this.store.upsertGoalOptionSet(resolvedSet);
    this.store.appendEvent(
      sessionId,
      this.store.getOrchestratorRunId(sessionId),
      "GOAL_OPTIONS_APPLIED",
      {
        optionSetId: resolvedSet.id,
        title: resolvedSet.title,
        selections: normalizedSelections,
        customNotes: normalizedNotes,
        extraGoalsCount: request.extraGoals.length,
        appliedOperationsCount: compiledOperations.length,
        autoSelected,
        reason,
      },
      { sourceClient: autoSelected ? "SYSTEM" : "VSCODE" },
    );

    const resolution: GoalOptionSetResolution = {
      optionSet: resolvedSet,
      applied: true,
      autoSelected,
      goals: updatedGoals,
    };
    const waiter = this.pendingOptionSets.get(optionSetId);
    if (waiter) {
      waiter.resolve(resolution);
    }
    return resolution;
  }

  dismissOptionSet(
    sessionId: string,
    optionSetId: string,
    reason = "dismissed by user",
  ): GoalOptionSetResolution {
    this.store.getSession(sessionId);
    const optionSet = this.store.getGoalOptionSet(sessionId, optionSetId);
    if (optionSet.status !== "open") {
      throw new WorkflowConflictError(
        `goal option set ${JSON.stringify(optionSetId)} is already ${optionSet.status}`,
      );
    }
    const dismissed: GoalOptionSet = {
      ...optionSet,
      status: "dismissed",
      resolvedAt: Date.now(),
    };
    this.store.upsertGoalOptionSet(dismissed);
    this.store.appendEvent(
      sessionId,
      this.store.getOrchestratorRunId(sessionId),
      "GOAL_OPTIONS_APPLIED",
      {
        optionSetId: dismissed.id,
        title: dismissed.title,
        dismissed: true,
        reason,
      },
    );
    const resolution: GoalOptionSetResolution = {
      optionSet: dismissed,
      applied: false,
      autoSelected: false,
      goals: this.store.listGoals(sessionId),
    };
    const waiter = this.pendingOptionSets.get(optionSetId);
    if (waiter) {
      waiter.resolve(resolution);
    }
    return resolution;
  }

  setGoals(
    sessionId: string,
    request: SetGoalsRequest,
    authoredBy: "user" | "agent" = "user",
  ): SubGoal[] {
    const session = this.store.getSession(sessionId);
    if (request.syncTasks && session.status === "WAITING_APPROVAL")
      throw new WorkflowConflictError("計畫等待核准，請先退回計畫再同步目標任務。");
    const orchestratorRunId = this.store.getOrchestratorRunId(sessionId);
    const now = Date.now();
    const created: SubGoal[] = [];
    for (const [index, item] of request.goals.entries()) {
      const goal: SubGoal = {
        id: item.id ?? randomUUID(),
        sessionId,
        title: item.title,
        acceptanceCriteria: item.acceptanceCriteria,
        priority: item.priority,
        verifierAgent: item.verifierAgent,
        dependsOn: item.dependsOn,
        status: "ACTIVE",
        revision: 1,
        authoredBy,
        supersededBy: null,
        verificationNote: null,
        createdAt: now + index,
        updatedAt: now + index,
      };
      this.store.upsertGoal(goal);
      this.store.appendEvent(sessionId, orchestratorRunId, "GOAL_CREATED", {
        goalId: goal.id,
        title: goal.title,
        priority: goal.priority,
        verifierAgent: goal.verifierAgent,
        authoredBy,
      });
      created.push(goal);
    }
    if (request.syncTasks) {
      this.store.syncGoalTasks(sessionId, this.store.listGoals(sessionId));
    }
    return this.store.listGoals(sessionId);
  }

  reviseGoals(sessionId: string, request: ReviseGoalsRequest): SubGoal[] {
    const session = this.store.getSession(sessionId);
    if (request.syncTasks && session.status === "WAITING_APPROVAL")
      throw new WorkflowConflictError("計畫等待核准，請先退回計畫再同步目標任務。");
    const orchestratorRunId = this.store.getOrchestratorRunId(sessionId);
    const now = Date.now();

    for (const [index, op] of request.operations.entries()) {
      if (op.op === "add") {
        const goal: SubGoal = {
          id: op.goal.id ?? randomUUID(),
          sessionId,
          title: op.goal.title,
          acceptanceCriteria: op.goal.acceptanceCriteria,
          priority: op.goal.priority,
          verifierAgent: op.goal.verifierAgent,
          dependsOn: op.goal.dependsOn,
          status: "ACTIVE",
          revision: 1,
          authoredBy: request.authoredBy,
          supersededBy: null,
          verificationNote: null,
          createdAt: now + index,
          updatedAt: now + index,
        };
        this.store.upsertGoal(goal);
        this.store.appendEvent(sessionId, orchestratorRunId, "GOAL_CREATED", {
          goalId: goal.id,
          title: goal.title,
          reason: request.reason,
          authoredBy: request.authoredBy,
        });
        continue;
      }

      if (op.op === "refine") {
        const existing = this.store.getGoal(sessionId, op.goalId);
        const refined: SubGoal = {
          ...existing,
          title: op.title ?? existing.title,
          acceptanceCriteria: op.acceptanceCriteria ?? existing.acceptanceCriteria,
          priority: op.priority ?? existing.priority,
          verifierAgent: op.verifierAgent ?? existing.verifierAgent,
          status: existing.status === "VERIFIED" ? "ACTIVE" : existing.status,
          revision: existing.revision + 1,
          updatedAt: now + index,
        };
        this.store.upsertGoal(refined);
        this.store.appendEvent(sessionId, orchestratorRunId, "GOAL_REVISED", {
          goalId: refined.id,
          revision: refined.revision,
          reason: request.reason,
          authoredBy: request.authoredBy,
        });
        continue;
      }

      if (op.op === "supersede") {
        const existing = this.store.getGoal(sessionId, op.goalId);
        let replacementId: string | null = null;
        if (op.replacement) {
          replacementId = op.replacement.id ?? randomUUID();
          const replacement: SubGoal = {
            id: replacementId,
            sessionId,
            title: op.replacement.title,
            acceptanceCriteria: op.replacement.acceptanceCriteria,
            priority: op.replacement.priority,
            verifierAgent: op.replacement.verifierAgent,
            dependsOn: op.replacement.dependsOn,
            status: "ACTIVE",
            revision: 1,
            authoredBy: request.authoredBy,
            supersededBy: null,
            verificationNote: null,
            createdAt: now + index,
            updatedAt: now + index,
          };
          this.store.upsertGoal(replacement);
          this.store.appendEvent(sessionId, orchestratorRunId, "GOAL_CREATED", {
            goalId: replacement.id,
            title: replacement.title,
            supersedes: existing.id,
            reason: op.reason,
            authoredBy: request.authoredBy,
          });
        }
        const superseded: SubGoal = {
          ...existing,
          status: "SUPERSEDED",
          supersededBy: replacementId,
          revision: existing.revision + 1,
          updatedAt: now + index,
        };
        this.store.upsertGoal(superseded);
        this.store.appendEvent(sessionId, orchestratorRunId, "GOAL_SUPERSEDED", {
          goalId: superseded.id,
          supersededBy: replacementId,
          reason: op.reason,
          authoredBy: request.authoredBy,
        });
      }
    }

    const updated = this.store.listGoals(sessionId);
    if (request.syncTasks) {
      this.store.syncGoalTasks(sessionId, updated);
    }
    return updated;
  }

  /**
   * Agent-initiated living goal revision:
   * - Low-risk refinements (`add` prerequisite / `refine` criteria) apply immediately with audit events.
   * - Scope-changing revisions (`supersede` a user-authored goal) pause for remote user approval via
   *   InteractiveApprovalGate before applying!
   */
  async proposeAgentRevision(
    scope: ToolScope,
    input: GoalProposeRevisionInput,
    options: { signal?: AbortSignal; approvalTimeoutMs?: number } = {},
  ): Promise<{ applied: boolean; approvalId?: string; goals: SubGoal[] }> {
    const existingGoals = this.store.listGoals(scope.sessionId);
    const requiresUserApproval = input.operations.some((op) => {
      if (op.op !== "supersede") {
        return false;
      }
      const target = existingGoals.find((goal) => goal.id === op.goalId);
      return target?.authoredBy === "user";
    });

    this.store.appendEvent(scope.sessionId, scope.agentRunId, "GOAL_REVISION_PROPOSED", {
      operations: input.operations,
      reason: input.reason,
      requiresUserApproval,
    });

    if (requiresUserApproval) {
      const decision = await this.approvals.requestApproval(scope.sessionId, scope.agentRunId, {
        tool: "goals.propose_revision",
        summary: `Agent wants to supersede user goal(s): ${input.reason}`,
        payload: { operations: input.operations, reason: input.reason },
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.approvalTimeoutMs ? { timeoutMs: options.approvalTimeoutMs } : {}),
      });
      if (!decision.approved) {
        return {
          applied: false,
          approvalId: decision.approvalId,
          goals: this.store.listGoals(scope.sessionId),
        };
      }
      const goals = this.reviseGoals(scope.sessionId, {
        operations: input.operations,
        reason: input.reason,
        authoredBy: "agent",
        syncTasks: true,
      });
      return { applied: true, approvalId: decision.approvalId, goals };
    }

    const goals = this.reviseGoals(scope.sessionId, {
      operations: input.operations,
      reason: input.reason,
      authoredBy: "agent",
      syncTasks: true,
    });
    return { applied: true, goals };
  }

  /**
   * Dispatches each eligible sub-goal to its own specialized verifier agent
   * (`verifierAgent`: e.g. `test-verifier`, `security-verifier`, `verifier`) in parallel,
   * keeping each verifier's context window focused strictly on its sub-goal.
   */
  async verifySubGoals(
    sessionId: string,
    input: GoalVerifyInput = {},
    signal?: AbortSignal,
  ): Promise<SubGoalVerificationResult[]> {
    const session = this.store.getSession(sessionId);
    const allGoals = this.store.listGoals(sessionId);
    const targetIds = input.goalIds ? new Set(input.goalIds) : null;
    const candidates = allGoals.filter(
      (goal) =>
        goal.status !== "SUPERSEDED" &&
        goal.status !== "VERIFIED" &&
        (!targetIds || targetIds.has(goal.id)),
    );
    if (candidates.length === 0) {
      return [];
    }

    // Resolve the entire batch before taking a checkpoint or starting any model.
    const projectDefinitions = await this.definitions.loadProjectDefinitions(session.worktreePath);
    const available = new Map(this.definitions.list(projectDefinitions).map((d) => [d.name, d]));
    const parentRunId = this.store.getOrchestratorRunId(sessionId);
    const dispatch = candidates.map((goal) => {
      const definition = available.get(goal.verifierAgent);
      if (!definition || definition.role !== "verifier") {
        const reason = definition ? "wrong-role" : "missing-definition";
        this.store.appendEvent(sessionId, parentRunId, "GOAL_VERIFICATION_BLOCKED", {
          goalId: goal.id,
          verifierAgent: goal.verifierAgent,
          reason,
        });
        throw new WorkflowConflictError(
          "無法驗證子目標，請指定已安裝且角色為 verifier 的驗證員。" +
            goal.verifierAgent +
            " (" +
            reason +
            ")",
        );
      }
      return { goal, definition };
    });
    const baseSha = await this.backend.headSha(session.repoPath);
    const checkpoint = await this.backend.createCheckpoint(
      session.worktreePath,
      session.id,
      "subgoal-verify",
    );
    const diffResult = await this.backend.runCommand(session.worktreePath, [
      "git",
      "diff",
      "--stat",
      baseSha,
      checkpoint.sha,
    ]);
    const diffStat = diffResult.exitCode === 0 ? diffResult.stdout.slice(0, 4_000) : "";
    const structuralDiff = this.structuralDiff
      ? await this.structuralDiff.compareWorktree(session.worktreePath, baseSha, checkpoint.sha)
      : null;
    return Promise.all(
      dispatch.map(({ goal, definition }) =>
        this.verifySingleSubGoal(
          session.id,
          session.worktreePath,
          parentRunId,
          goal,
          diffStat,
          structuralDiff,
          definition,
          signal,
        ),
      ),
    );
  }

  private async verifySingleSubGoal(
    sessionId: string,
    worktreePath: string,
    parentRunId: string,
    goal: SubGoal,
    diffStat: string,
    structuralDiff: unknown,
    definition: AgentDefinition,
    signal?: AbortSignal,
  ): Promise<SubGoalVerificationResult> {
    const runId = this.store.createAgentRun({
      sessionId,
      role: "verifier",
      modelId: this.model.modelId,
      parentRunId,
      worktreePath,
      leaseDurationMs: 60_000,
    });
    this.store.appendEvent(sessionId, runId, "SUBAGENT_DISPATCHED", {
      definition: definition.name,
      role: "verifier",
      goalId: goal.id,
      goalTitle: goal.title,
    });

    const scope: ToolScope = {
      sessionId,
      agentRunId: runId,
      role: definition.role,
      groups: definition.toolGroups,
      toolNames: this.store.contextPolicy(sessionId).minimal
        ? definition.toolNames.filter(minimalTool)
        : definition.toolNames,
    };
    const tools = this.scopeAgentTools(
      scope,
      activationSignals({ objective: goal.title, taskTitle: goal.title }),
    );

    const ledger = new RunUsage(this.store, sessionId, runId, this.maxTokensPerSession);
    const usage = ledger.total;
    const started = performance.now();
    const stepModel: StepModel = {
      next: async (turn, stepSignal) => {
        const limit =
          this.model instanceof RoutedAgentModel
            ? this.model.profileForRoute(definition.modelRoute)?.maxTools
            : undefined;
        const selected = tools.descriptors().slice(0, limit);
        const submitted = tools.recordSelection(selected);
        const generation = await ledger.measure(() =>
          this.model.step(
            definition,
            turn,
            submitted,
            stepSignal,
            ({ kind, attempt, limit }) => {
              this.store.appendEvent(sessionId, runId, "MODEL_RESPONSE_REJECTED", {
                role: definition.role,
                kind,
                attempt,
                limit,
              });
            },
            ledger,
          ),
        );
        return generation.step;
      },
    };

    try {
      const outcome = await new MicroKernel(stepModel, tools, {
        maxSteps: 8,
        onToolSuccess: (tool) => {
          this.store.appendEvent(sessionId, runId, "PLUGIN_TOOL_SUCCEEDED", { tool });
        },
        onFailure: (failure) => {
          this.store.appendEvent(sessionId, runId, "KERNEL_FAILURE", {
            ...failure,
            role: definition.role,
            goalId: goal.id,
            promptTokens: usage.promptTokens,
            completionTokens: usage.completionTokens,
          });
        },
        ...(signal ? { signal } : {}),
      }).run({
        sessionId,
        agentRunId: runId,
        objective: `Verify sub-goal: ${goal.title}`,
        systemPrompt: definition.systemPrompt,
        artifacts: {
          goalId: goal.id,
          goalTitle: goal.title,
          acceptanceCriteria: goal.acceptanceCriteria,
          priority: goal.priority,
          diffStat,
          structuralDiff,
        },
      });
      const approved = outcome.artifact?.approved === true;
      const staleGoal = outcome.artifact?.staleGoal === true;
      const reason =
        typeof outcome.artifact?.reason === "string" ? outcome.artifact.reason : outcome.content;
      const suggestedRevision =
        typeof outcome.artifact?.suggestedRevision === "string"
          ? outcome.artifact.suggestedRevision
          : undefined;

      this.store.finishAgentRun(runId, {
        status: approved ? "completed" : "failed",
        wallTimeMs: Math.round(performance.now() - started),
        ...usage,
      });

      if (approved) {
        const verified: SubGoal = {
          ...goal,
          status: "VERIFIED",
          verificationNote: reason,
          updatedAt: Date.now(),
        };
        this.store.upsertGoal(verified);
        this.store.appendEvent(sessionId, runId, "GOAL_VERIFIED", {
          goalId: goal.id,
          verifierAgent: definition.name,
          reason,
        });
      } else if (staleGoal) {
        this.store.appendEvent(sessionId, runId, "GOAL_REVISION_PROPOSED", {
          goalId: goal.id,
          verifierAgent: definition.name,
          staleGoal: true,
          reason,
          ...(suggestedRevision ? { suggestedRevision } : {}),
        });
      }
      this.store.appendEvent(sessionId, runId, "SUBAGENT_RESULT", {
        definition: definition.name,
        role: "verifier",
        goalId: goal.id,
        ok: approved,
        staleGoal,
        reason,
      });

      return {
        goalId: goal.id,
        title: goal.title,
        verifierAgent: definition.name,
        approved,
        staleGoal,
        reason,
        ...(suggestedRevision ? { suggestedRevision } : {}),
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.store.finishAgentRun(runId, {
        status: "failed",
        wallTimeMs: Math.round(performance.now() - started),
        ...usage,
      });
      return {
        goalId: goal.id,
        title: goal.title,
        verifierAgent: definition.name,
        approved: false,
        staleGoal: false,
        reason,
      };
    }
  }
}

function validateOptionGroups(groups: readonly GoalOptionGroup[]): void {
  const groupIds = new Set<string>();
  for (const group of groups) {
    if (groupIds.has(group.id)) {
      throw new WorkflowConflictError(`duplicate option group id ${JSON.stringify(group.id)}`);
    }
    groupIds.add(group.id);
    const optionIds = new Set<string>();
    for (const option of group.options) {
      if (optionIds.has(option.id)) {
        throw new WorkflowConflictError(
          `duplicate option id ${JSON.stringify(option.id)} in group ${JSON.stringify(group.id)}`,
        );
      }
      optionIds.add(option.id);
    }
  }
}

function buildRecommendedSelections(groups: readonly GoalOptionGroup[]): Record<string, string[]> {
  const selections: Record<string, string[]> = {};
  for (const group of groups) {
    const recommended = group.options.filter((opt) => opt.recommended).map((opt) => opt.id);
    if (group.selectionMode === "single") {
      const picked = recommended[0] ?? (group.required ? group.options[0]?.id : undefined);
      selections[group.id] = picked ? [picked] : [];
    } else if (recommended.length > 0) {
      selections[group.id] = recommended;
    } else if (group.required && group.options[0]) {
      selections[group.id] = [group.options[0].id];
    } else {
      selections[group.id] = [];
    }
  }
  return selections;
}

function attachFineTuneNote(op: GoalRevisionOp, groupTitle: string, note: string): GoalRevisionOp {
  const fineTuneCriterion = `Fine-tune (${groupTitle}): ${note}`;
  if (op.op === "add") {
    return {
      ...op,
      goal: {
        ...op.goal,
        acceptanceCriteria: [...op.goal.acceptanceCriteria, fineTuneCriterion],
      },
    };
  }
  if (op.op === "refine") {
    return {
      ...op,
      acceptanceCriteria: [...(op.acceptanceCriteria ?? []), fineTuneCriterion],
    };
  }
  if (op.op === "supersede" && op.replacement) {
    return {
      ...op,
      replacement: {
        ...op.replacement,
        acceptanceCriteria: [...op.replacement.acceptanceCriteria, fineTuneCriterion],
      },
    };
  }
  return op;
}
