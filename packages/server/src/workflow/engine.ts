import { createHash, randomUUID } from "node:crypto";
import type {
  EventRecord,
  HookRunResult,
  PlanSpec,
  PromoteChat,
  ReviewBatch,
  Session,
  SteeringMessage,
  TaskRoute,
  ToolResult,
  WorkflowReuse,
} from "@scrapyard/protocol";
import { maxSteeringLength } from "@scrapyard/protocol";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import type { RepositoryRegistry } from "../backends/repository-registry.js";
import { buildRepoMap } from "../code-search/repo-map.js";
import { WorkflowConflictError } from "../errors.js";
import type { HookRunner } from "../hooks.js";
import { InstructionLoader } from "../instructions.js";
import type { PlanningModel } from "../model/types.js";
import { RunUsage } from "../model/usage.js";
import { ToolPolicy } from "../policy.js";
import { activatedSkillText } from "../skills/activation.js";
import { agentActivity } from "../store/agent-activity.js";
import type { EventStore } from "../store/event-store.js";
import { remapPlan } from "./plan.js";

type Promotion = { baseTree: string; resultTree: string; signal: AbortSignal };

export class WorkflowEngine {
  private readonly locks = new Map<string, Promise<void>>();
  private readonly trialRuns = new Set<string>();
  private readonly planning = new Set<string>();
  isPlanning(id: string) {
    return this.planning.has(id);
  }

  guardHarnessTrial(agentRunId: string) {
    this.trialRuns.add(agentRunId);
    return () => this.trialRuns.delete(agentRunId);
  }

  constructor(
    readonly store: EventStore,
    private readonly registry: RepositoryRegistry,
    private readonly backend: GitWorktreeBackend,
    private readonly hookRunner: HookRunner,
    private readonly planningModel: PlanningModel,
    private readonly policy: ToolPolicy = new ToolPolicy(),
    private readonly instructions = new InstructionLoader(),
    private readonly maxTokensPerSession?: number,
  ) {}

  async reuseWorkflow({ sessionId, planSeq, requestId }: WorkflowReuse): Promise<Session> {
    return this.withSessionLock(sessionId, async () => {
      const digest = createHash("sha256")
        .update(JSON.stringify(["reuse-workflow", sessionId, planSeq]))
        .digest("hex");
      const previous = this.store.database
        .prepare("SELECT session_id,digest FROM workspace_submissions WHERE request_id=?")
        .get(requestId);
      if (previous) {
        if (previous.digest !== digest) throw new WorkflowConflictError("重用請求識別碼已被使用。");
        return this.store.getSession(String(previous.session_id));
      }
      const source = this.store.getConversation(sessionId);
      if (
        source.executionMode !== "REMOTE_REPO" ||
        !source.plan ||
        this.store.workflowInbox(sessionId).planSeq !== planSeq
      )
        throw new WorkflowConflictError("請先確認目前專案的計畫版本。");
      const seed = { sourceId: source.id, planSeq, plan: remapPlan(source.plan) };
      // Resolve the registered repository head. No session files, grants or queue entries follow the plan.
      return this.createSession(source.repoId, undefined, undefined, { requestId, digest }, seed);
    });
  }

  async createSession(
    repoId?: string,
    externalChatId?: string,
    baseSha?: string,
    submission?: { requestId: string; digest: string },
    seed?: { sourceId: string; planSeq: number; plan: PlanSpec },
  ): Promise<Session> {
    if (repoId === undefined)
      return this.store.createSession({
        id: randomUUID(),
        repoId: "",
        repoPath: "",
        worktreePath: "",
        chatOnly: true,
        ...(externalChatId ? { externalChatId } : {}),
      }).session;
    const repoPath = await this.registry.resolve(repoId);
    const sessionId = randomUUID();
    const worktreePath = await this.backend.createSessionWorktree(repoPath, sessionId, baseSha);
    try {
      return this.store.createSession(
        {
          id: sessionId,
          ...(submission ? { submission } : {}),
          repoId,
          repoPath,
          worktreePath,
          ...(externalChatId ? { externalChatId } : {}),
        },
        seed,
      ).session;
    } catch (error) {
      await this.backend.removeWorktree(repoPath, worktreePath);
      await this.backend.removeBranch(repoPath, `scrapyard/session/${sessionId}`);
      throw error;
    }
  }

  async attachRepository(id: string, repoId: string, baseSha?: string): Promise<Session> {
    return this.withSessionLock(id, async () => {
      const session = this.store.getConversation(id);
      if (session.executionMode !== "CHAT_ONLY") {
        if (!baseSha && session.repoId === repoId) return session;
        throw new WorkflowConflictError("This conversation already has a project worktree");
      }
      return this.bindRepository(id, repoId, baseSha);
    });
  }

  async promoteChat(input: PromoteChat, prepare: () => Promise<string>): Promise<Session> {
    const { sessionId, target } = input;
    return this.withSessionLock(sessionId, async () => {
      const digest = "promote:" + createHash("sha256").update(JSON.stringify(input)).digest("hex");
      const prior = this.store.checkPromotion(input, digest);
      if (prior) return prior;
      const sha = await prepare();
      try {
        return await this.bindRepository(sessionId, target.repoId, sha, { input, sha, digest });
      } catch (error) {
        if (target.kind === "fresh")
          throw new WorkflowConflictError(
            "本機儲存庫已建立，對話尚未連結。請重新開啟並用「已有儲存庫」重試。",
          );
        throw error;
      }
    });
  }

  private async bindRepository(
    id: string,
    repoId: string,
    baseSha?: string,
    promotion?: { input: PromoteChat; sha: string; digest: string },
  ): Promise<Session> {
    const repoPath = await this.registry.resolve(repoId);
    const worktree = await this.backend.createSessionWorktree(repoPath, id, baseSha);
    try {
      return this.store.attachRepository(id, repoId, repoPath, worktree, promotion);
    } catch (error) {
      await this.backend.removeWorktree(repoPath, worktree);
      await this.backend.removeBranch(repoPath, `scrapyard/session/${id}`);
      throw error;
    }
  }

  /**
   * Atomically forks a session (conversation plan/tasks + exact Shadow Git
   * filesystem state) into an isolated sibling branch and worktree.
   */
  async forkSession(sessionId: string, checkpointSha?: string): Promise<Session> {
    return this.withSessionLock(sessionId, async () => {
      const parent = this.store.getSession(sessionId);
      const sourceSha = checkpointSha
        ? this.store.getCheckpoint(sessionId, checkpointSha).sha
        : (await this.backend.createCheckpoint(parent.worktreePath, parent.id, "fork-snapshot"))
            .sha;
      const forkedId = randomUUID();
      const baseHead = await this.backend.headSha(parent.worktreePath);
      const worktreePath = await this.backend.createSessionWorktree(
        parent.repoPath,
        forkedId,
        baseHead,
      );
      try {
        await this.backend.restoreCheckpoint(worktreePath, sourceSha);
        // The snapshot contains files, not permission to run. Require a new review
        // even if the source was already in ACT or all of its steps were held.
        const { event } = this.store.createSession(
          {
            id: forkedId,
            repoId: parent.repoId,
            repoPath: parent.repoPath,
            worktreePath,
          },
          parent.plan
            ? {
                sourceId: parent.id,
                planSeq: this.store.workflowInbox(parent.id).planSeq,
                plan: remapPlan(parent.plan),
              }
            : undefined,
        );
        const forkedOrchestratorRunId = event.agentRunId;
        this.store.appendEvent(
          parent.id,
          this.store.getOrchestratorRunId(parent.id),
          "SESSION_FORKED",
          {
            forkedSessionId: forkedId,
            sourceSha,
          },
        );
        this.store.appendEvent(forkedId, forkedOrchestratorRunId, "SESSION_FORKED", {
          parentSessionId: parent.id,
          sourceSha,
        });
        return this.store.getSession(forkedId);
      } catch (error) {
        await this.backend.removeWorktree(parent.repoPath, worktreePath);
        await this.backend.removeBranch(parent.repoPath, `scrapyard/session/${forkedId}`);
        throw error;
      }
    });
  }

  getSession(sessionId: string): Session {
    return this.store.getSession(sessionId);
  }

  listSessions(): Session[] {
    return this.store.listSessions();
  }

  taskRoute(sessionId: string): TaskRoute {
    const session = this.store.getSession(sessionId);
    const tasks = this.store.listTasks(sessionId);
    const agentRuns = this.store.listAgentRuns(sessionId);
    const activity = agentActivity(
      this.store,
      sessionId,
      agentRuns,
      new Set(tasks.map((t) => t.id)),
    );
    return {
      sessionId,
      ...(session.plan ? { planSeq: this.store.currentPlanSeq(sessionId) } : {}),
      workflowMode: session.workflowMode,
      status: session.status,
      objective: session.plan?.objective ?? null,
      steps: tasks.map((task) => ({
        id: task.id,
        title: task.title,
        status: task.status,
        verification:
          typeof task.artifact?.verification === "string" ? task.artifact.verification : null,
        dependencies: task.dependencies,
        assignedRunId: task.assignedRunId,
        attempt: task.attempt,
        error: task.error,
      })),
      agentRuns,
      ...(activity ? { agentActivity: activity } : {}),
      updatedAt: session.updatedAt,
    };
  }

  pendingSkills(sessionId: string) {
    const pending = new Set<string>();
    for (const { source, name } of this.store.pendingSteering(sessionId)) {
      if (source && name) pending.add(source + "/" + name);
    }
    return pending;
  }

  async steerSkill(
    sessionId: string,
    skill: { name: string; source: string; instructions: string },
    sourceClient: "WEB" | "OPEN_WEBUI" | "VSCODE" | "SYSTEM",
  ) {
    const label = skill.source + "/" + skill.name;
    const content = activatedSkillText(skill);
    if (!skill.instructions.trim() || content.length > maxSteeringLength)
      throw new WorkflowConflictError("技能內容為空或過長。");
    return this.withSessionLock(sessionId, async () => {
      if (this.store.getSession(sessionId).status === "COMPLETED")
        throw new WorkflowConflictError("completed sessions cannot accept steering");
      this.store.appendSteering(sessionId, sourceClient, content, "已啟用技能 " + label, skill);
    });
  }

  async steerReview(sessionId: string, content: string, reviewBatch: ReviewBatch) {
    return this.withSessionLock(sessionId, async () =>
      this.store.appendSteering(sessionId, "WEB", content, content, { reviewBatch }),
    );
  }

  async steer(
    sessionId: string,
    content: string,
    sourceClient: "OPEN_WEBUI" | "WEB" | "VSCODE" | "SYSTEM" = "SYSTEM",
    displayContent = content,
  ): Promise<SteeringMessage> {
    return this.withSessionLock(sessionId, async () => {
      const session = this.store.getSession(sessionId);
      if (session.status === "COMPLETED") {
        throw new WorkflowConflictError("completed sessions cannot accept steering");
      }
      return this.store.appendSteering(sessionId, sourceClient, content, displayContent);
    });
  }

  listEvents(sessionId: string, afterSeq = 0, limit = 500): EventRecord[] {
    return this.store.listEvents(sessionId, afterSeq, limit);
  }

  async generatePlan(sessionId: string, objective: string): Promise<PlanSpec> {
    return (await this.planForReview(sessionId, objective)).plan;
  }

  async planForReview(sessionId: string, objective: string, signal?: AbortSignal) {
    return this.withSessionLock(sessionId, async () => {
      const session = this.store.getSession(sessionId);
      this.requirePlanMode(session);
      const runId = this.store.createAgentRun({
        sessionId,
        role: "orchestrator",
        modelId: this.planningModel.modelId,
        parentRunId: this.store.getOrchestratorRunId(sessionId),
        worktreePath: session.worktreePath,
      });
      this.store.appendEvent(
        sessionId,
        runId,
        "MODEL_REQUESTED",
        { objective, modelId: this.planningModel.modelId },
        { expectedVersion: session.version },
      );
      const started = performance.now();
      this.planning.add(sessionId);
      try {
        const summary = await this.backend.repositorySummary(session.worktreePath);
        const repoMap = await buildRepoMap(session.worktreePath, { maxTokens: 1_200 }).catch(
          () => null,
        );
        const instructions = this.instructions.load(session.worktreePath);
        const earlier = this.store.conversationBeforeBinding(sessionId);
        const enrichedSummary = [
          earlier && "Earlier project conversation (user-provided context):\n" + earlier,
          summary,
          repoMap?.text ? `Exported symbol map:\n${repoMap.text}` : "",
          instructions.content ? `AGENTS.md instructions:\n${instructions.content}` : "",
        ]
          .filter(Boolean)
          .join("\n\n");
        const meter = new RunUsage(this.store, sessionId, runId, this.maxTokensPerSession);
        signal?.throwIfAborted();
        const generation = await meter.measure(() =>
          this.planningModel.generatePlan(objective, enrichedSummary, meter, signal),
        );
        signal?.throwIfAborted();
        this.store.recordPlan(sessionId, runId, generation.plan, generation.guidance);
        this.store.finishAgentRun(runId, {
          status: "completed",
          wallTimeMs: elapsedMs(started),
          promptTokens: generation.promptTokens,
          cachedTokens: generation.cachedTokens,
          completionTokens: generation.completionTokens,
        });
        return { plan: generation.plan, planSeq: this.store.currentPlanSeq(sessionId) };
      } catch (error) {
        const message = errorMessage(error);
        this.store.finishAgentRun(runId, {
          status: "failed",
          wallTimeMs: elapsedMs(started),
        });
        this.store.appendEvent(
          sessionId,
          runId,
          "FAILED",
          { phase: "planning", error: message },
          { update: { status: "RUNNING", lastError: message } },
        );
        throw error;
      } finally {
        this.planning.delete(sessionId);
      }
    });
  }

  async submitPlan(sessionId: string, plan: PlanSpec): Promise<PlanSpec> {
    return this.withSessionLock(sessionId, async () => {
      const session = this.store.getSession(sessionId);
      this.requirePlanMode(session);
      this.store.recordPlan(sessionId, this.store.getOrchestratorRunId(sessionId), plan);
      return plan;
    });
  }

  async resolveApproval(sessionId: string, approved: boolean, planSeq: number): Promise<Session> {
    return this.withSessionLock(sessionId, async () => {
      const session = this.store.getSession(sessionId);
      this.requirePlanMode(session);
      if (session.status !== "WAITING_APPROVAL" || !session.plan) {
        throw new WorkflowConflictError("the session does not have a PlanSpec awaiting approval");
      }
      if (
        !Number.isSafeInteger(planSeq) ||
        planSeq <= 0 ||
        this.store.currentPlanSeq(sessionId) !== planSeq
      ) {
        throw new WorkflowConflictError("計畫已更新，請重新檢視最新步驟後再決定。");
      }
      if (approved && this.store.listQueuedPrompts(sessionId).length)
        throw new WorkflowConflictError(
          "請先檢視看板佇列。將追加要求納入計畫或另存後清空佇列，才能核准。",
        );
      this.store.appendEvent(
        sessionId,
        this.store.getOrchestratorRunId(sessionId),
        approved ? "PLAN_APPROVED" : "PLAN_REJECTED",
        { approved, planSeq },
        {
          sourceClient: "VSCODE",
          expectedVersion: session.version,
          update: {
            workflowMode: approved ? "ACT" : "PLAN",
            status: "RUNNING",
            lastError: null,
          },
        },
      );
      return this.store.getSession(sessionId);
    });
  }

  async applyPatch(sessionId: string, patch: string, promotion?: Promotion): Promise<ToolResult> {
    return this.withSessionLock(sessionId, async () => {
      const session = this.store.getSession(sessionId);
      this.policy.requireApplyPatch(session);
      if (promotion) this.policy.validateTrialPatch(patch);
      else this.policy.validatePatch(patch);
      const toolCallId = randomUUID();
      const runId = this.store.createAgentRun({
        sessionId,
        role: "coder",
        modelId: "control-plane",
        parentRunId: this.store.getOrchestratorRunId(sessionId),
        worktreePath: session.worktreePath,
      });
      this.store.appendEvent(
        sessionId,
        runId,
        "TOOL_PROPOSED",
        {
          tool: "apply_patch",
          toolCallId,
          patch,
          patchSha256: createHash("sha256").update(patch).digest("hex"),
          ...(promotion ? { verifiedTree: promotion.resultTree } : {}),
        },
        { expectedVersion: session.version },
      );
      return this.executePatch(session, runId, toolCallId, patch, false, promotion);
    });
  }

  async applyPatchForRun(
    sessionId: string,
    agentRunId: string,
    worktreePath: string,
    patch: string,
  ): Promise<ToolResult> {
    const session = this.store.getSession(sessionId);
    if (this.trialRuns.has(agentRunId)) {
      const run = this.store.getAgentRun(agentRunId);
      if (
        sessionId !== run.sessionId ||
        worktreePath !== run.worktreePath ||
        worktreePath === session.worktreePath
      )
        throw new WorkflowConflictError("Harness² requires the active isolated worktree");
      this.policy.validateTrialPatch(patch);
    } else {
      if (worktreePath === session.worktreePath) return this.applyPatch(sessionId, patch);
      this.policy.validatePatch(patch);
    }
    this.policy.requireApplyPatch(session);
    const toolCallId = randomUUID();
    this.store.appendEvent(sessionId, agentRunId, "TOOL_PROPOSED", {
      tool: "apply_patch",
      toolCallId,
      worktreePath,
      patch,
      patchSha256: createHash("sha256").update(patch).digest("hex"),
    });
    return this.executeIsolatedPatch(session, agentRunId, worktreePath, toolCallId, patch);
  }

  async restoreCheckpoint(sessionId: string, checkpointSha: string): Promise<Session> {
    return this.withSessionLock(sessionId, async () => {
      const session = this.store.getSession(sessionId);
      const checkpoint = this.store.getCheckpoint(sessionId, checkpointSha);
      await this.backend.restoreCheckpoint(session.worktreePath, checkpoint.sha);
      this.store.appendEvent(
        sessionId,
        this.store.getOrchestratorRunId(sessionId),
        "CHECKPOINT_RESTORED",
        {
          checkpointId: checkpoint.id,
          sha: checkpoint.sha,
          treeSha: checkpoint.treeSha,
        },
        {
          checkpointSha: checkpoint.sha,
          update: { status: "RUNNING", lastError: null },
        },
      );
      return this.store.getSession(sessionId);
    });
  }

  async completeSession(sessionId: string): Promise<Session> {
    return this.withSessionLock(sessionId, async () => {
      const session = this.store.getSession(sessionId);
      if (session.workflowMode !== "ACT") {
        throw new WorkflowConflictError("only an ACT session can be completed");
      }
      if (session.status === "COMPLETED") {
        throw new WorkflowConflictError("the session is already completed");
      }
      const runId = this.store.getOrchestratorRunId(sessionId);
      try {
        const hooks = await this.hookRunner.run(session.worktreePath, "on_stop", "on_stop", {
          sessionId,
        });
        this.recordHookResults(sessionId, runId, hooks);
      } catch (error) {
        const message = errorMessage(error);
        this.store.appendEvent(
          sessionId,
          runId,
          "FAILED",
          { phase: "on_stop", error: message },
          { update: { status: "RUNNING", lastError: message } },
        );
        throw error;
      }
      this.store.appendEvent(
        sessionId,
        runId,
        "COMPLETED",
        { verified: true },
        { update: { status: "COMPLETED", lastError: null } },
      );
      return this.store.getSession(sessionId);
    });
  }

  async resume(sessionId: string): Promise<ToolResult | null> {
    return this.withSessionLock(sessionId, async () => {
      const session = this.store.getSession(sessionId);
      const proposal = this.store.pendingRootPatch(sessionId);
      if (!proposal) {
        return null;
      }
      if (session.workflowMode !== "ACT") {
        throw new WorkflowConflictError("a pending tool cannot resume before Plan approval");
      }
      if (proposal.payload.verifiedTree)
        throw new WorkflowConflictError("Interrupted Harness² promotion requires a new comparison");
      const toolCallId = proposal.payload.toolCallId;
      const patch = proposal.payload.patch;
      if (typeof toolCallId !== "string" || typeof patch !== "string") {
        throw new WorkflowConflictError("pending tool payload is incomplete");
      }
      const before = this.store
        .listCheckpoints(sessionId)
        .find((checkpoint) => checkpoint.label === `before-tool:${toolCallId}`);
      if (before) {
        await this.backend.restoreCheckpoint(session.worktreePath, before.sha);
        this.store.appendEvent(
          sessionId,
          proposal.agentRunId,
          "CHECKPOINT_RESTORED",
          {
            checkpointId: before.id,
            sha: before.sha,
            reason: "resume_pending_tool",
          },
          { checkpointSha: before.sha },
        );
      }
      return this.executePatch(
        this.store.getSession(sessionId),
        proposal.agentRunId,
        toolCallId,
        patch,
        true,
      );
    });
  }

  private async executePatch(
    session: Session,
    runId: string,
    toolCallId: string,
    patch: string,
    resumed: boolean,
    promotion?: Promotion,
  ): Promise<ToolResult> {
    const started = performance.now();
    const hooks: HookRunResult[] = [];
    let beforeCheckpointSha: string | null = null;
    let afterCheckpointSha: string | null = null;
    let failure: string | null = null;
    try {
      const before = this.store.saveCheckpoint(
        await this.backend.createCheckpoint(
          session.worktreePath,
          session.id,
          `before-tool:${toolCallId}`,
        ),
        runId,
      );
      if (promotion) {
        promotion.signal.throwIfAborted();
        if (before.treeSha !== promotion.baseTree)
          throw new WorkflowConflictError("Workspace changed during Harness² trials");
      }
      beforeCheckpointSha = before.sha;

      const preHooks = await this.hookRunner.run(
        session.worktreePath,
        "pre_tool_use",
        "apply_patch",
        { sessionId: session.id, toolCallId, patch },
      );
      hooks.push(...preHooks);
      this.recordHookResults(session.id, runId, preHooks);

      await this.backend.applyPatch(session.worktreePath, patch);
      const postHooks = await this.hookRunner.run(
        session.worktreePath,
        "post_tool_use",
        "apply_patch",
        { sessionId: session.id, toolCallId },
      );
      hooks.push(...postHooks);
      this.recordHookResults(session.id, runId, postHooks);
      if (promotion) {
        const applied = this.store.saveCheckpoint(
          await this.backend.createCheckpoint(
            session.worktreePath,
            session.id,
            "harness2:verify-promotion",
          ),
          runId,
        );
        promotion.signal.throwIfAborted();
        if (applied.treeSha !== promotion.resultTree)
          throw new WorkflowConflictError("Applied tree differs from verified Harness² output");
      }
      const after = this.store.saveCheckpoint(
        await this.backend.createCheckpoint(
          session.worktreePath,
          session.id,
          `after-tool:${toolCallId}`,
        ),
        runId,
      );
      afterCheckpointSha = after.sha;
    } catch (error) {
      failure = errorMessage(error);
      if (beforeCheckpointSha) {
        try {
          await this.backend.restoreCheckpoint(session.worktreePath, beforeCheckpointSha);
          this.store.appendEvent(
            session.id,
            runId,
            "CHECKPOINT_RESTORED",
            { sha: beforeCheckpointSha, reason: "tool_failure_rollback" },
            { checkpointSha: beforeCheckpointSha },
          );
        } catch (restoreError) {
          failure = `${failure}; rollback also failed: ${errorMessage(restoreError)}`;
        }
      }
    }

    const result: ToolResult = {
      toolCallId,
      ok: failure === null,
      beforeCheckpointSha,
      afterCheckpointSha,
      hooks,
      error: failure,
      resumed,
    };
    this.store.appendEvent(
      session.id,
      runId,
      "TOOL_RESULT",
      { ...result },
      {
        ...(afterCheckpointSha || beforeCheckpointSha
          ? { checkpointSha: (afterCheckpointSha ?? beforeCheckpointSha) as string }
          : {}),
        update: { status: "RUNNING", lastError: failure },
      },
    );
    this.store.finishAgentRun(runId, {
      status: failure ? "failed" : "completed",
      wallTimeMs: elapsedMs(started),
    });
    return result;
  }

  private async executeIsolatedPatch(
    session: Session,
    runId: string,
    worktreePath: string,
    toolCallId: string,
    patch: string,
  ): Promise<ToolResult> {
    const hooks: HookRunResult[] = [];
    let beforeCheckpointSha: string | null = null;
    let afterCheckpointSha: string | null = null;
    let failure: string | null = null;
    try {
      const before = this.store.saveCheckpoint(
        await this.backend.createCheckpoint(worktreePath, session.id, `before-tool:${toolCallId}`),
        runId,
      );
      beforeCheckpointSha = before.sha;

      const preHooks = await this.hookRunner.run(worktreePath, "pre_tool_use", "apply_patch", {
        sessionId: session.id,
        toolCallId,
        patch,
      });
      hooks.push(...preHooks);
      this.recordHookResults(session.id, runId, preHooks);

      await this.backend.applyPatch(worktreePath, patch);
      const postHooks = await this.hookRunner.run(worktreePath, "post_tool_use", "apply_patch", {
        sessionId: session.id,
        toolCallId,
      });
      hooks.push(...postHooks);
      this.recordHookResults(session.id, runId, postHooks);
      const after = this.store.saveCheckpoint(
        await this.backend.createCheckpoint(worktreePath, session.id, `after-tool:${toolCallId}`),
        runId,
      );
      afterCheckpointSha = after.sha;
    } catch (error) {
      failure = errorMessage(error);
      if (beforeCheckpointSha) {
        try {
          await this.backend.restoreCheckpoint(worktreePath, beforeCheckpointSha);
          this.store.appendEvent(
            session.id,
            runId,
            "CHECKPOINT_RESTORED",
            { sha: beforeCheckpointSha, worktreePath, reason: "tool_failure_rollback" },
            { checkpointSha: beforeCheckpointSha },
          );
        } catch (restoreError) {
          failure = `${failure}; rollback also failed: ${errorMessage(restoreError)}`;
        }
      }
    }

    const result: ToolResult = {
      toolCallId,
      ok: failure === null,
      beforeCheckpointSha,
      afterCheckpointSha,
      hooks,
      error: failure,
      resumed: false,
    };
    this.store.appendEvent(
      session.id,
      runId,
      "TOOL_RESULT",
      { ...result, worktreePath },
      {
        ...(afterCheckpointSha || beforeCheckpointSha
          ? { checkpointSha: (afterCheckpointSha ?? beforeCheckpointSha) as string }
          : {}),
      },
    );
    return result;
  }

  private recordHookResults(sessionId: string, runId: string, results: HookRunResult[]): void {
    for (const result of results) {
      this.store.appendEvent(sessionId, runId, "HOOK_RESULT", { ...result });
    }
  }

  private requirePlanMode(session: Session): void {
    if (session.workflowMode !== "PLAN") {
      throw new WorkflowConflictError("this operation is only available in PLAN mode");
    }
    if (session.status === "COMPLETED") {
      throw new WorkflowConflictError("the session is already completed");
    }
  }

  private async withSessionLock<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(sessionId) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.locks.set(sessionId, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.locks.get(sessionId) === current) {
        this.locks.delete(sessionId);
      }
    }
  }
}

function elapsedMs(started: number): number {
  return Math.max(0, Math.round(performance.now() - started));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
