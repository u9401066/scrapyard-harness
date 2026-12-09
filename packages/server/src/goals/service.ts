import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { MicroKernel, type StepModel } from "@scrapyard/kernel";
import type { PluginBus, ToolScope } from "@scrapyard/plugins";
import type {
  AgentDefinition,
  GoalInspectInput,
  GoalProposeRevisionInput,
  GoalVerifyInput,
  ReviseGoalsRequest,
  SetGoalsRequest,
  SubGoal,
} from "@scrapyard/protocol";
import type { AgentDefinitionRegistry } from "../agents/definitions.js";
import type { InteractiveApprovalGate } from "../approvals/gate.js";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import type { StructuralDiffService } from "../code-review/structural-diff.js";
import type { AgentModel, AgentStepGeneration, AgentToolDescriptor } from "../model/types.js";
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

/**
 * Living Multi-Goal Mode service:
 * - holds multiple concurrent, simplified sub-goals per session
 * - supports bidirectional user AND autonomous agent goal revisions with full audit lineage
 * - pauses scope-changing agent revisions (`supersede`) for remote approval via InteractiveApprovalGate
 * - dispatches independent specialist verifier agents per sub-goal in parallel
 * - detects stale/obsolete goals during verification and emits GOAL_REVISION_PROPOSED
 */
export class LivingGoalService {
  constructor(
    private readonly store: EventStore,
    private readonly backend: GitWorktreeBackend,
    private readonly definitions: AgentDefinitionRegistry,
    private readonly plugins: PluginBus,
    private readonly model: AgentModel,
    private readonly structuralDiff: StructuralDiffService | null,
    private readonly approvals: InteractiveApprovalGate,
  ) {}

  listGoals(sessionId: string, includeSuperseded = true): SubGoal[] {
    this.store.getSession(sessionId);
    const goals = this.store.listGoals(sessionId);
    return includeSuperseded ? goals : goals.filter((goal) => goal.status !== "SUPERSEDED");
  }

  inspect(
    scope: ToolScope,
    input: GoalInspectInput,
  ): {
    sessionId: string;
    activeCount: number;
    verifiedCount: number;
    goals: SubGoal[];
  } {
    const goals = this.listGoals(scope.sessionId, input.includeSuperseded);
    return {
      sessionId: scope.sessionId,
      activeCount: goals.filter((g) => g.status === "ACTIVE" || g.status === "IN_PROGRESS").length,
      verifiedCount: goals.filter((g) => g.status === "VERIFIED").length,
      goals,
    };
  }

  setGoals(
    sessionId: string,
    request: SetGoalsRequest,
    authoredBy: "user" | "agent" = "user",
  ): SubGoal[] {
    this.store.getSession(sessionId);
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
    this.store.getSession(sessionId);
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
    const projectDefinitions = await this.definitions.loadProjectDefinitions(session.worktreePath);
    const parentRunId = this.store.getOrchestratorRunId(sessionId);

    return Promise.all(
      candidates.map((goal) =>
        this.verifySingleSubGoal(
          session.id,
          session.worktreePath,
          parentRunId,
          goal,
          diffStat,
          structuralDiff,
          projectDefinitions,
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
    projectDefinitions: readonly AgentDefinition[],
    signal?: AbortSignal,
  ): Promise<SubGoalVerificationResult> {
    let definition: AgentDefinition;
    try {
      definition = this.definitions.get(goal.verifierAgent, projectDefinitions);
    } catch {
      definition = this.definitions.forRole("verifier", projectDefinitions);
    }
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
      ...(definition.toolNames.length > 0 ? { toolNames: definition.toolNames } : {}),
    };
    const tools = this.plugins.scoped(scope);
    const allowlist = definition.toolNames.length > 0 ? new Set(definition.toolNames) : null;
    const descriptors: AgentToolDescriptor[] = tools
      .list()
      .filter((tool) => !allowlist || allowlist.has(tool.name))
      .map((tool) => ({
        name: tool.name,
        group: tool.group,
        description: tool.description,
        readOnly: tool.readOnly,
        ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
      }));

    const usage = { promptTokens: 0, cachedTokens: 0, completionTokens: 0 };
    const started = performance.now();
    const stepModel: StepModel = {
      next: async (turn, stepSignal) => {
        const generation = (await this.model.step(
          definition,
          turn,
          descriptors,
          stepSignal,
        )) as AgentStepGeneration;
        usage.promptTokens += generation.promptTokens;
        usage.cachedTokens += generation.cachedTokens;
        usage.completionTokens += generation.completionTokens;
        return generation.step;
      },
    };

    try {
      const outcome = await new MicroKernel(stepModel, tools, {
        maxSteps: 8,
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
