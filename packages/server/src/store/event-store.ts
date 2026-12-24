import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  type AgentRole,
  type AgentRunRecord,
  activationRulesSchema,
  agentRunSchema,
  type BranchMemory,
  type BranchSessionRequest,
  branchFromSchema,
  branchSessionRequestSchema,
  type ChatAttachmentSummary,
  type CheckpointRecord,
  type ContextChange,
  type ContextPolicy,
  checkpointSchema,
  contextPolicySchema,
  type DiagnosticEvent,
  type EventRecord,
  type EventType,
  type EvolutionMetrics,
  type EvolutionProposal,
  type EvolutionReplay,
  eventSchema,
  evolutionProposalSchema,
  evolutionReplaySchema,
  type GoalOptionSet,
  goalOptionSetSchema,
  HARNESS_VERSION,
  type OrganizeSessionRequest,
  organizeSessionRequestSchema,
  type PlannerGuidance,
  type PlanSpec,
  type PromoteChat,
  plannerGuidanceSchema,
  planSpecSchema,
  type QueuedPrompt,
  queuedPromptSchema,
  type RefinementReport,
  type ReviewBatch,
  refinementReportSchema,
  reviewBatchSchema,
  type Session,
  type SessionBranch,
  type SessionOrganization,
  type SessionStatus,
  type SteeringMessage,
  type SubGoal,
  sessionOrganizationSchema,
  sessionSchema,
  steeringMessageSchema,
  subGoalSchema,
  type TaskRecord,
  type TaskStatus,
  taskSchema,
  type WorkflowMode,
  type WorkflowRequest,
  workExecutionSchema,
} from "@scrapyard/protocol";
import { z } from "zod";
import { StaleSessionError, StoreError, WorkflowConflictError } from "../errors.js";
import { validateGoalDependencies } from "../goals/dependencies.js";
import { plannedInbox, prepareChange } from "./planned-guidance.js";
import { SCHEMA_SQL, SCHEMA_VERSION } from "./schema.js";
import { prepareBranch } from "./session-branch.js";

// Preserve the receipt for a deliberately retired goal without treating it
// as a recoverable failure. An ambiguous effect always remains a blocker.
export function retiredGoalSql(alias: "t" | "tasks") {
  return `(${alias}.status IN ('PENDING','BLOCKED')
    AND (${alias}.status='PENDING' OR ${alias}.error IS 'goal superseded')
    AND EXISTS (SELECT 1 FROM goals g WHERE g.id=${alias}.id
      AND g.session_id=${alias}.session_id AND g.status='SUPERSEDED'
      AND json_extract(${alias}.artifact_json,'$.goalId')=g.id))`;
}

// One session owns one worktree. Even independent nodes must wait for the
// existing lease to be reconciled. A blocked, uncertain effect can still be
// in the tree, so an unrelated commit must not absorb it before review.
export function readyTaskSql(key: "?" | "s.id") {
  return `SELECT t.id FROM tasks t
       WHERE t.session_id=${key} AND t.status='PENDING'
         AND NOT ${retiredGoalSql("t")}
         AND NOT EXISTS (
           SELECT 1 FROM tasks owner WHERE owner.session_id=t.session_id AND (
             owner.status='IN_PROGRESS' OR (owner.status='BLOCKED' AND EXISTS (
               SELECT 1 FROM events r WHERE r.session_id=owner.session_id
                 AND r.agent_run_id=owner.assigned_run_id AND (
                   (r.event_type='AGENT_RECOVERED' AND json_extract(r.payload_json,'$.reason')='effect_uncertain')
                   OR (r.event_type='TASK_UPDATED' AND json_extract(r.payload_json,'$.checkpointMismatch')=1)
                 )
             ))
           )
         )
         AND NOT EXISTS (
           SELECT 1 FROM task_dependencies td JOIN tasks dependency ON dependency.id=td.depends_on
           WHERE td.task_id=t.id AND dependency.status!='DONE'
         )
         AND COALESCE((
            SELECT json_extract(e.payload_json,'$.held') FROM events e
            WHERE e.session_id=t.session_id AND e.event_type='WORKFLOW_GATE'
              AND e.seq>COALESCE((SELECT MAX(seq) FROM events WHERE session_id=t.session_id AND event_type='PLAN_CREATED'),0)
              AND json_extract(e.payload_json,'$.taskId')=t.id
            ORDER BY seq DESC LIMIT 1
         ),0)=0
       ORDER BY (t.attempt>0) DESC,t.updated_at,t.id LIMIT 1`;
}

// A follow-up is not a task until its receipt and first lease commit together.
// Background pickup must not undo a stop. Explicit continue can still dequeue.
export function queuedFollowUpSql(key: "?" | "s.id", automatic = true) {
  const stopped = automatic
    ? `AND COALESCE((
         SELECT event_type FROM events WHERE session_id=q.session_id AND event_type IN
           ('SESSION_CANCELLED','SESSION_RESUMED','PLAN_APPROVED','TASK_RETRIED','TASK_CLAIMED')
         ORDER BY session_seq DESC LIMIT 1
       ),'') <> 'SESSION_CANCELLED'`
    : "";
  return `SELECT q.id FROM queued_prompts q
       WHERE q.session_id=${key} AND q.status='queued'
         AND EXISTS (SELECT 1 FROM tasks WHERE session_id=q.session_id AND status='DONE')
         AND NOT EXISTS (SELECT 1 FROM tasks WHERE session_id=q.session_id AND status<>'DONE'
           AND NOT ${retiredGoalSql("tasks")})
         ${stopped}
       ORDER BY q.created_at,q.rowid LIMIT 1`;
}

// The model gateway's archive belongs to its own session namespace.
export function chatReplyText(content: string): string {
  // A few compatible models prefix their final answer with a reasoning block.
  // Only the model prefix is interpreted. Quoted examples and fenced source stay literal.
  let answer = content;
  while (/^\s*<think>/i.test(answer)) {
    const close = /<\/think>/i.exec(answer);
    if (!close) return "模型尚未提供最終回覆，請重試。";
    answer = answer.slice(close.index + close[0].length).trimStart();
  }
  const text = answer.replace(
    /\n+---\r?\nNo files changed\.\r?\n\[Workspace\]\(\/agent\/sessions\/([a-f0-9-]{32,36})\) · \[Download zip\]\(\/agent\/sessions\/\1\/archive\.zip\)\s*$/,
    "",
  );
  const details = /^<details><summary>([^\n]*)<\/summary>\s*\n([\s\S]*)\n\s*<\/details>$/.exec(
    text,
  );
  return details ? details[1] + "\n\n" + details[2]?.trim() : text;
}
// Recognize the exact gateway receipt in pre-presentation histories as well.
export function steeringReceipt(id: string) {
  return (
    "Steering message recorded for session `" +
    id +
    "`; active agents will consume it on the next turn."
  );
}
export function isTranscriptEvent(event: EventRecord) {
  return (
    event.eventType === "SESSION_CHAT" &&
    !(
      event.payload.role === "assistant" &&
      (event.payload.presentation === "activity" ||
        event.payload.content === steeringReceipt(event.sessionId))
    )
  );
}
type SessionUpdate = {
  workflowMode?: WorkflowMode;
  status?: SessionStatus;
  plan?: PlanSpec;
  lastError?: string | null;
};

type EventOptions = {
  sourceClient?: EventRecord["sourceClient"];
  checkpointSha?: string;
  update?: SessionUpdate;
  expectedVersion?: number;
};

type CreateSessionInput = {
  submission?: { requestId: string; digest: string };
  chatOnly?: boolean;
  id: string;
  repoId: string;
  repoPath: string;
  worktreePath: string;
  externalChatId?: string;
};

type CreateAgentRunInput = {
  sessionId: string;
  role: AgentRole;
  modelId: string;
  parentRunId?: string;
  worktreePath?: string;
  leaseDurationMs?: number;
};

type SessionRow = {
  id: string;
  automatic_title: string | null;
  organization_json: string | null;
  branch_json: string | null;
  external_chat_id: string | null;
  repo_id: string;
  repo_path: string;
  worktree_path: string;
  execution_mode: string;
  workflow_mode: string;
  harness_version: string;
  status: string;
  version: number;
  plan_json: string | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
};

// Metadata edits are immutable snapshots. The subqueries use existing
// session indexes and do not depend on the transcript page a client opened.
const conversationSelect = `SELECT s.*,
  (SELECT json_extract(payload_json, '$.branchFrom') FROM events
   WHERE session_id=s.id AND session_seq=1 AND event_type='SESSION_CREATED') AS branch_json,
  (SELECT payload_json FROM events
   WHERE session_id=s.id AND event_type='SESSION_ORGANIZED'
   ORDER BY session_seq DESC LIMIT 1) AS organization_json,
  (SELECT substr(json_extract(payload_json, '$.content'), 1, 90) FROM events
   WHERE session_id=s.id AND event_type='SESSION_CHAT' AND json_extract(payload_json,'$.role')='user'
   ORDER BY seq LIMIT 1) AS automatic_title FROM sessions s`;
const organizationFields = sessionOrganizationSchema.omit({ sessionId: true });
function organizationFromRow(row: SessionRow) {
  return row.organization_json
    ? organizationFields.parse(JSON.parse(row.organization_json))
    : { title: null, archived: false };
}

type EventRow = {
  seq: number;
  session_id: string;
  session_seq: number;
  agent_run_id: string;
  source_client: string;
  event_type: string;
  checkpoint_sha: string | null;
  payload_json: string;
  payload_sha256: string;
  created_at: number;
};

type TaskRow = {
  id: string;
  session_id: string;
  assigned_run_id: string | null;
  title: string;
  status: string;
  artifact_json: string | null;
  attempt: number;
  error: string | null;
  updated_at: number;
  lease_expires_at: number | null;
};

type AgentRunRow = {
  id: string;
  session_id: string;
  parent_run_id: string | null;
  role: string;
  worktree_path: string | null;
  model_id: string;
  prompt_tokens: number;
  cached_tokens: number;
  completion_tokens: number;
  wall_time_ms: number;
  status: string;
  lease_expires_at: number | null;
  last_heartbeat_at: number | null;
  created_at: number;
};

type CheckpointRow = {
  id: string;
  session_id: string;
  sha: string;
  parent_sha: string;
  tree_sha: string;
  label: string;
  event_seq: number | null;
  created_at: number;
};

type EvolutionProposalRow = {
  id: string;
  session_id: string | null;
  title: string;
  baseline_manifest_json: string;
  proposed_manifest_json: string;
  rationale: string;
  metrics_json: string;
  status: string;
  created_at: number;
  updated_at: number;
};

const handoffsSchema = z
  .array(
    z.strictObject({
      taskId: z.string().uuid(),
      audience: z.enum(["coder", "explorer", "verifier"]),
      text: z.string().trim().min(1).max(800),
    }),
  )
  .max(4);

export class EventStore {
  readonly database: DatabaseSync;
  private readonly listeners = new Map<string, Set<(event: EventRecord) => void>>();
  private pendingEmits: EventRecord[] | null = null;

  constructor(databasePath: string) {
    mkdirSync(path.dirname(databasePath), { recursive: true });
    this.database = new DatabaseSync(databasePath, { timeout: 5_000 });
  }

  subscribe(sessionId: string, listener: (event: EventRecord) => void): () => void {
    const bucket = this.listeners.get(sessionId) ?? new Set<(event: EventRecord) => void>();
    bucket.add(listener);
    this.listeners.set(sessionId, bucket);
    return () => {
      bucket.delete(listener);
      if (bucket.size === 0) {
        this.listeners.delete(sessionId);
      }
    };
  }

  initialize(): void {
    this.database.exec("PRAGMA journal_mode = WAL");
    this.database.exec("PRAGMA foreign_keys = ON");
    this.database.exec("PRAGMA busy_timeout = 5000");
    this.database.exec(SCHEMA_SQL);
    this.ensureColumn("agent_runs", "lease_expires_at", "INTEGER");
    this.ensureColumn("agent_runs", "last_heartbeat_at", "INTEGER");
    this.ensureColumn("tasks", "lease_expires_at", "INTEGER");
    this.database.exec(
      "CREATE INDEX IF NOT EXISTS idx_agent_runs_lease ON agent_runs (status, lease_expires_at)",
    );
    this.database
      .prepare("INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?, ?)")
      .run(SCHEMA_VERSION, Date.now());
  }

  close(): void {
    this.database.close();
  }

  createSession(
    input: CreateSessionInput,
    seed?: { sourceId: string; planSeq: number; plan: PlanSpec },
  ): { session: Session; event: EventRecord } {
    return this.transaction(() => {
      if (!seed) return this.createSessionLocked(input);
      const source = this.getSession(seed.sourceId);
      if (
        !source.plan ||
        source.repoId !== input.repoId ||
        source.repoPath !== input.repoPath ||
        this.workflowInbox(source.id).planSeq !== seed.planSeq
      )
        throw new WorkflowConflictError("來源計畫或專案已更新，請重新整理。");
      const result = this.createSessionLocked(input);
      this.recordPlanLocked(input.id, result.event.agentRunId, planSpecSchema.parse(seed.plan), []);
      return { ...result, session: this.getSession(input.id) };
    });
  }

  branchSession(sourceSessionId: string, request: BranchSessionRequest): SessionBranch {
    const input = branchSessionRequestSchema.parse(request);
    const { sourceSeq, action, requestId } = input;
    const branchFrom = { sessionId: sourceSessionId, sourceSeq };
    const branchKey = createHash("sha256").update(requestId).digest("hex");
    this.getConversation(sourceSessionId);
    const { messages, draft, memory } = prepareBranch(this, sourceSessionId, input);
    // Serialized across processes. Keep the idempotency key in the immutable
    // creation event, separate from workspace planning submissions.
    return this.transaction(() => {
      const previous = this.database
        .prepare(`SELECT s.id, e.payload_json FROM sessions s
        CROSS JOIN events e WHERE e.session_id=s.id AND e.session_seq=1 AND e.event_type='SESSION_CREATED'
        AND json_extract(e.payload_json, '$.branchKey')=? LIMIT 1`)
        .get(branchKey);
      if (previous) {
        const saved = JSON.parse(String(previous.payload_json));
        if (
          saved.branchFrom?.sessionId !== sourceSessionId ||
          saved.branchFrom?.sourceSeq !== sourceSeq ||
          saved.branchAction !== action
        )
          throw new WorkflowConflictError("此分支請求識別碼已用於不同訊息或操作。");
        return { sessionId: String(previous.id), sourceSessionId, sourceSeq, action, draft };
      }
      const sessionId = randomUUID();
      const { event } = this.createSessionLocked(
        { id: sessionId, chatOnly: true, repoId: "", repoPath: "", worktreePath: "" },
        {
          branchFrom,
          branchKey,
          branchAction: action,
          ...(memory ? { branchMemory: memory } : {}),
        },
      );
      for (const message of messages)
        this.appendEventLocked(sessionId, event.agentRunId, "SESSION_CHAT", message);
      return { sessionId, sourceSessionId, sourceSeq, action, draft };
    });
  }

  private createSessionLocked(
    input: CreateSessionInput,
    branch?: {
      branchFrom: { sessionId: string; sourceSeq: number };
      branchKey: string;
      branchMemory?: BranchMemory;
      branchAction: BranchSessionRequest["action"];
    },
  ): { session: Session; event: EventRecord } {
    const runId = randomUUID();
    const now = Date.now();
    try {
      this.database
        .prepare(
          `INSERT INTO sessions (
              id, external_chat_id, repo_id, repo_path, worktree_path,
              execution_mode, workflow_mode, harness_version, status,
              version, plan_json, last_error, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'PLAN', ?, 'RUNNING',
              0, NULL, NULL, ?, ?)`,
        )
        .run(
          input.id,
          input.externalChatId ?? null,
          input.repoId,
          input.repoPath,
          input.worktreePath,
          input.chatOnly ? "CHAT_ONLY" : "REMOTE_REPO",
          HARNESS_VERSION,
          now,
          now,
        );
      this.database
        .prepare(
          `INSERT INTO agent_runs (
              id, session_id, parent_run_id, role, worktree_path, model_id,
              prompt_tokens, cached_tokens, completion_tokens, wall_time_ms,
              status, created_at
            ) VALUES (?, ?, NULL, 'orchestrator', ?, 'control-plane',
              0, 0, 0, 0, 'running', ?)`,
        )
        .run(runId, input.id, input.chatOnly ? null : input.worktreePath, now);
      if (input.submission)
        this.database
          .prepare("INSERT INTO workspace_submissions(request_id,digest,session_id) VALUES(?,?,?)")
          .run(input.submission.requestId, input.submission.digest, input.id);
      const event = this.appendEventLocked(
        input.id,
        runId,
        "SESSION_CREATED",
        {
          repoId: input.repoId,
          worktreePath: input.worktreePath,
          workflowMode: "PLAN",
          ...branch,
        },
        branch ? { sourceClient: "WEB" } : {},
      );
      return { session: this.getConversation(input.id), event };
    } catch (error) {
      throw new StoreError(`could not create session: ${errorMessage(error)}`);
    }
  }

  getSession(sessionId: string): Session {
    const session = this.getConversation(sessionId);
    if (session.executionMode === "CHAT_ONLY")
      throw new StoreError("Choose a repository before using coding tools");
    return session;
  }

  private conversationRow(sessionId: string): SessionRow {
    const row = this.database.prepare(conversationSelect + " WHERE s.id=?").get(sessionId) as
      | SessionRow
      | undefined;
    if (!row) throw new StoreError(`session ${JSON.stringify(sessionId)} was not found`);
    return row;
  }

  getConversation(sessionId: string): Session {
    return this.sessionFromRow(this.conversationRow(sessionId));
  }

  listConversations(): Session[] {
    const rows = this.database
      .prepare(conversationSelect + " ORDER BY s.updated_at DESC")
      .all() as SessionRow[];
    return rows.map((row) => this.sessionFromRow(row));
  }

  organizeConversation(
    sessionId: string,
    request: OrganizeSessionRequest,
    sourceClient: "WEB" | "VSCODE",
  ): SessionOrganization {
    const input = organizeSessionRequestSchema.parse(request);
    // Serialize read/modify/write so a rename in a second client cannot undo
    // an archive. Retried requests with the same state emit no extra events.
    return this.transaction(() => {
      const current = organizationFromRow(this.conversationRow(sessionId));
      const title = input.action === "rename" ? input.title || null : current.title;
      const archived = input.action === "rename" ? current.archived : input.action === "archive";
      if (title !== current.title || archived !== current.archived) {
        this.appendEventLocked(
          sessionId,
          this.getOrchestratorRunId(sessionId),
          "SESSION_ORGANIZED",
          { title, archived },
          { sourceClient },
        );
      }
      return { sessionId, title, archived };
    });
  }

  checkPromotion(input: PromoteChat, digest: string): Session | undefined {
    const { id, sessionId, throughSeq } = input;
    const session = this.getConversation(sessionId);
    const prior = this.database
      .prepare("SELECT session_id,digest FROM workspace_submissions WHERE request_id=?")
      .get(id);
    if (prior?.session_id === sessionId && prior.digest === digest) return session;
    if (prior || this.database.prepare("SELECT 1 FROM work_items WHERE id=?").get(id))
      throw new WorkflowConflictError("工作識別碼已使用。");
    if (session.executionMode !== "CHAT_ONLY" || session.archived)
      throw new WorkflowConflictError("請使用尚未連結儲存庫、未封存的一般對話。");
    const last = this.sessionMessages(sessionId).messages.at(-1);
    if (
      last?.seq !== throughSeq ||
      last.payload.role !== "assistant" ||
      !this.database
        .prepare(
          "SELECT 1 FROM events WHERE session_id=? AND event_type='SESSION_CHAT' AND json_extract(payload_json,'$.role')='user'",
        )
        .get(sessionId)
    )
      throw new WorkflowConflictError("對話已更新或仍在回覆，請重新開啟並確認內容。");
    return undefined;
  }

  attachRepository(
    id: string,
    repoId: string,
    repoPath: string,
    worktreePath: string,
    promotion?: { input: PromoteChat; digest: string; sha: string },
  ): Session {
    return this.transaction(() => {
      if (promotion) {
        const { input, digest, sha } = promotion;
        if (this.checkPromotion(input, digest)) throw new WorkflowConflictError("對話已連結。");
        const { target, objective, acceptance } = input;
        const projectId = target.kind === "project" ? target.projectId : randomUUID();
        const companions = input.companions ?? [];
        const repositories = [repoId, ...companions.map((member) => member.repoId)];
        if (target.kind !== "project")
          this.database
            .prepare("INSERT INTO work_projects(id,name,members) VALUES(?,?,?)")
            .run(projectId, target.name, JSON.stringify(repositories));
        else {
          // Worktree creation may have yielded to a concurrent project edit.
          const project = this.database
            .prepare("SELECT members FROM work_projects WHERE id=?")
            .get(projectId);
          const members = new Set<string>(project ? JSON.parse(String(project.members)) : []);
          if (repositories.some((r) => !members.has(r)))
            throw new WorkflowConflictError("專案成員已變更，請重新選擇。");
        }
        this.database
          .prepare(
            "INSERT INTO work_items(id,project_id,objective,acceptance,created_at) VALUES(?,?,?,?,?)",
          )
          .run(input.id, projectId, objective, acceptance, Date.now());
        this.database
          .prepare(
            "INSERT INTO work_members(item_id,repo_id,base,sha,request_id) VALUES(?,?,'head',?,?)",
          )
          .run(input.id, repoId, sha, input.id);
        for (const member of companions) {
          this.database
            .prepare(
              "INSERT INTO work_members(item_id,repo_id,base,sha,request_id) VALUES(?,?,'head',?,?)",
            )
            .run(input.id, member.repoId, member.sha, randomUUID());
          if (member.referenceOnly)
            this.database
              .prepare("INSERT INTO work_references(item_id,repo_id) VALUES(?,?)")
              .run(input.id, member.repoId);
        }
        this.database
          .prepare("INSERT INTO workspace_submissions(request_id,digest,session_id) VALUES(?,?,?)")
          .run(input.id, digest, id);
      }
      const updated = this.database
        .prepare(
          "UPDATE sessions SET repo_id=?,repo_path=?,worktree_path=?,execution_mode='REMOTE_REPO' WHERE id=? AND execution_mode='CHAT_ONLY'",
        )
        .run(repoId, repoPath, worktreePath, id);
      if (!updated.changes) throw new StoreError("This conversation already has a repository");
      const run = this.getOrchestratorRunId(id);
      this.database
        .prepare("UPDATE agent_runs SET worktree_path=? WHERE id=?")
        .run(worktreePath, run);
      this.appendEventLocked(id, run, "SESSION_REPOSITORY_ATTACHED", {
        repoId,
        worktreePath,
        ...(promotion
          ? { workId: promotion.input.id, throughSeq: promotion.input.throughSeq }
          : {}),
      });
      return this.getSession(id);
    });
  }

  listSessions(): Session[] {
    const rows = this.database
      .prepare(
        conversationSelect + " WHERE s.execution_mode != 'CHAT_ONLY' ORDER BY s.created_at DESC",
      )
      .all() as SessionRow[];
    return rows.map((row) => this.sessionFromRow(row));
  }

  // A new approval takes its place behind waiting work. Each claim moves that
  // session to the back, using the global event order even across restarts.
  dispatchOrder(): Session[] {
    const rows = this.database
      .prepare(
        conversationSelect +
          `
      WHERE s.execution_mode!='CHAT_ONLY' AND s.workflow_mode='ACT' AND s.status='RUNNING'
      ORDER BY (SELECT e.seq FROM events e WHERE e.session_id=s.id
        AND e.event_type IN ('PLAN_APPROVED','TASK_CLAIMED')
        ORDER BY e.session_seq DESC LIMIT 1),s.created_at,s.id`,
      )
      .all() as SessionRow[];
    return rows.map((row) => this.sessionFromRow(row));
  }

  getSessionByExternalChatId(externalChatId: string): Session | null {
    const row = this.database
      .prepare(conversationSelect + " WHERE s.external_chat_id = ?")
      .get(externalChatId) as SessionRow | undefined;
    return row ? this.sessionFromRow(row) : null;
  }

  listEvolutionProposals(sessionId?: string): EvolutionProposal[] {
    const rows = (
      sessionId
        ? this.database
            .prepare(
              "SELECT * FROM evolution_proposals WHERE session_id = ? ORDER BY created_at DESC",
            )
            .all(sessionId)
        : this.database.prepare("SELECT * FROM evolution_proposals ORDER BY created_at DESC").all()
    ) as EvolutionProposalRow[];
    return rows.map((row) => this.evolutionProposalFromRow(row));
  }

  evolutionEventCounts(sessionId: string) {
    return this.database
      .prepare(
        `SELECT count(*) FILTER (WHERE event_type='REPAIR_ATTEMPTED') AS repairAttempts,
                count(*) FILTER (WHERE event_type='ESCALATED') AS escalations,
                count(*) FILTER (WHERE event_type='CONTEXT_PROJECTED' AND json_extract(payload_json,'$.mode') IN ('mid-loop','overflow')) AS compactions
         FROM events WHERE session_id=? AND event_type IN ('REPAIR_ATTEMPTED','ESCALATED','CONTEXT_PROJECTED')`,
      )
      .get(sessionId) as { repairAttempts: number; escalations: number; compactions: number };
  }

  // A paged transcript may end before a proposal's result. Stream only the
  // evidence needed for replay, in order, without loading chat or model turns.
  *evolutionTrace(sessionId: string) {
    const events = this.database.prepare(
      `SELECT * FROM events WHERE session_id=? AND (
        event_type='EVOLUTION_PROPOSED' OR
        (event_type IN ('TOOL_PROPOSED','TOOL_RESULT') AND json_type(payload_json,'$.worktreePath') IS NULL)
      ) ORDER BY session_seq`,
    );
    for (const row of events.iterate(sessionId)) yield this.eventFromRow(row as EventRow);
  }

  getEvolutionProposal(proposalId: string): EvolutionProposal {
    const row = this.database
      .prepare("SELECT * FROM evolution_proposals WHERE id = ?")
      .get(proposalId) as EvolutionProposalRow | undefined;
    if (!row) {
      throw new StoreError(`evolution proposal ${JSON.stringify(proposalId)} was not found`);
    }
    return this.evolutionProposalFromRow(row);
  }

  createEvolutionProposal(input: {
    sessionId: string | null;
    title: string;
    baselineManifest: Record<string, unknown>;
    proposedManifest: Record<string, unknown>;
    rationale: string;
    metrics: EvolutionMetrics;
  }): EvolutionProposal {
    const now = Date.now();
    const proposal = evolutionProposalSchema.parse({
      id: randomUUID(),
      sessionId: input.sessionId,
      title: input.title,
      baselineManifest: input.baselineManifest,
      proposedManifest: input.proposedManifest,
      rationale: input.rationale,
      metrics: input.metrics,
      status: "proposed",
      createdAt: now,
      updatedAt: now,
    });
    return this.transaction(() => {
      this.database
        .prepare(
          `INSERT INTO evolution_proposals (
            id, session_id, title, baseline_manifest_json, proposed_manifest_json,
            rationale, metrics_json, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          proposal.id,
          proposal.sessionId,
          proposal.title,
          canonicalJson(proposal.baselineManifest),
          canonicalJson(proposal.proposedManifest),
          proposal.rationale,
          canonicalJson(proposal.metrics),
          proposal.status,
          proposal.createdAt,
          proposal.updatedAt,
        );
      if (proposal.sessionId) {
        this.appendEventLocked(
          proposal.sessionId,
          this.getOrchestratorRunId(proposal.sessionId),
          "EVOLUTION_PROPOSED",
          {
            proposalId: proposal.id,
            title: proposal.title,
            status: proposal.status,
            metrics: proposal.metrics,
          },
        );
      }
      return proposal;
    });
  }

  updateEvolutionProposalStatus(
    proposalId: string,
    status: EvolutionProposal["status"],
  ): EvolutionProposal {
    const update = this.database
      .prepare("UPDATE evolution_proposals SET status = ?, updated_at = ? WHERE id = ?")
      .run(status, Date.now(), proposalId);
    if (update.changes !== 1) {
      throw new StoreError(`evolution proposal ${JSON.stringify(proposalId)} was not found`);
    }
    return this.getEvolutionProposal(proposalId);
  }

  saveEvolutionReplay(input: Omit<EvolutionReplay, "id" | "createdAt">): EvolutionReplay {
    const replay = evolutionReplaySchema.parse({
      id: randomUUID(),
      ...input,
      createdAt: Date.now(),
    });
    this.database
      .prepare(
        `INSERT INTO evolution_replays (
          id, proposal_id, session_id, baseline_result_json,
          candidate_result_json, passed, wall_time_ms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        replay.id,
        replay.proposalId,
        replay.sessionId,
        canonicalJson(replay.baselineResult),
        canonicalJson(replay.candidateResult),
        replay.passed ? 1 : 0,
        replay.wallTimeMs,
        replay.createdAt,
      );
    return replay;
  }

  appendEvent(
    sessionId: string,
    agentRunId: string,
    eventType: EventType,
    payload: Record<string, unknown>,
    options: EventOptions = {},
  ): EventRecord {
    return this.transaction(() =>
      this.appendEventLocked(sessionId, agentRunId, eventType, payload, options),
    );
  }

  contextPolicy(sessionId: string): ContextPolicy {
    const row = this.database
      .prepare(
        "SELECT payload_json FROM events WHERE session_id=? AND event_type='CONTEXT_POLICY_CHANGED' ORDER BY session_seq DESC LIMIT 1",
      )
      .get(sessionId);
    return row
      ? contextPolicySchema.parse(JSON.parse(String(row.payload_json)))
      : { version: 0, profile: "balanced", inherit: true };
  }

  pendingCompact(sessionId: string) {
    const requested = this.database
      .prepare(
        "SELECT seq FROM events WHERE session_id=? AND event_type='CONTEXT_COMPACT_REQUESTED' ORDER BY session_seq DESC LIMIT 1",
      )
      .get(sessionId);
    if (!requested) return;
    const seq = Number(requested.seq);
    const ack = this.database
      .prepare(
        "SELECT 1 FROM events WHERE session_id=? AND seq>? AND event_type IN ('CONTEXT_PROJECTED','CONTEXT_COMPACT_SKIPPED') AND json_extract(payload_json,'$.requestSeq')=? LIMIT 1",
      )
      .get(sessionId, seq, seq);
    return ack ? undefined : seq;
  }

  // Recheck both project and conversation state under one SQLite writer lock.
  // Existing projections and subscribers see only committed tool and policy events.
  workExecution(sessionId: string) {
    const last = this.database
      .prepare(
        "SELECT payload_json FROM events WHERE session_id=? AND event_type='WORK_AGENT_COMPOSED' ORDER BY session_seq DESC LIMIT 1",
      )
      .get(sessionId);
    return workExecutionSchema.parse(
      last ? JSON.parse(String(last.payload_json)) : { profile: "inherit", strong: false },
    );
  }
  activationRules(sessionId: string) {
    const row = this.database
      .prepare(
        "SELECT payload_json FROM events WHERE session_id=? AND event_type='AGENT_RECIPE_APPLIED' ORDER BY session_seq DESC LIMIT 1",
      )
      .get(sessionId);
    return activationRulesSchema.parse(
      row ? (JSON.parse(String(row.payload_json)).conditions ?? []) : [],
    );
  }

  commitRecipe(
    sessionId: string,
    sourceClient: "WEB" | "VSCODE",
    prepare: () => {
      type:
        | "AGENT_RECIPE_SAVED"
        | "AGENT_RECIPE_DELETED"
        | "WORK_AGENT_COMPOSED"
        | "AGENT_RECIPE_APPLIED"
        | "CONTEXT_POLICY_CHANGED"
        | "INTEGRATION_ACCESS_CHANGED";
      payload: Record<string, unknown>;
    }[],
  ) {
    this.transaction(() => {
      const changes = prepare();
      const run = this.getOrchestratorRunId(sessionId);
      for (const change of changes)
        this.appendEventLocked(sessionId, run, change.type, change.payload, { sourceClient });
    });
  }

  changeContext(sessionId: string, change: ContextChange) {
    return this.transaction(() => {
      this.getConversation(sessionId);
      const run = this.getOrchestratorRunId(sessionId);
      if (change.action === "cancel") {
        if (this.pendingCompact(sessionId) !== change.requestSeq)
          throw new WorkflowConflictError("壓縮要求已變更，請重新整理。");
        return this.appendEventLocked(
          sessionId,
          run,
          "CONTEXT_COMPACT_SKIPPED",
          { mode: "manual", reason: "cancelled", requestSeq: change.requestSeq },
          { sourceClient: "WEB" },
        );
      }
      const policy = this.contextPolicy(sessionId);
      if (policy.version !== change.version)
        throw new WorkflowConflictError("設定已由其他用戶端更新，請重新整理。");
      const version = policy.version + 1;
      const next =
        change.action === "reset"
          ? { version, profile: "balanced", inherit: true }
          : {
              version,
              profile: change.profile,
              inherit: change.inherit,
              ...(change.recall !== undefined ? { recall: change.recall } : {}),
              ...(change.strategy ? { strategy: change.strategy } : {}),
              ...(change.editor ? { editor: change.editor } : {}),
              ...(change.minimal !== undefined ? { minimal: change.minimal } : {}),
              ...(change.pins ? { pins: change.pins } : {}),
              ...(change.review !== undefined ? { review: change.review } : {}),
            };
      return this.appendEventLocked(
        sessionId,
        run,
        "CONTEXT_POLICY_CHANGED",
        contextPolicySchema.parse(next),
        { sourceClient: "WEB" },
      );
    });
  }

  recordPlan(
    sessionId: string,
    agentRunId: string,
    input: PlanSpec,
    guidance: readonly PlannerGuidance[] = [],
  ): EventRecord {
    const plan = planSpecSchema.parse(input);
    return this.transaction(() => this.recordPlanLocked(sessionId, agentRunId, plan, guidance));
  }

  private recordPlanLocked(
    sessionId: string,
    agentRunId: string,
    plan: PlanSpec,
    guidance: readonly PlannerGuidance[],
  ) {
    const event = this.appendEventLocked(sessionId, agentRunId, "PLAN_CREATED", plan, {
      update: {
        plan,
        status: "WAITING_APPROVAL",
      },
    });
    this.database.prepare("DELETE FROM tasks WHERE session_id = ?").run(sessionId);
    const statement = this.database.prepare(
      `INSERT INTO tasks (
          id, session_id, assigned_run_id, title, status,
          artifact_json, attempt, error, updated_at
        ) VALUES (?, ?, NULL, ?, 'PENDING', ?, 0, NULL, ?)`,
    );
    const now = Date.now();
    for (const [index, task] of plan.tasks.entries()) {
      statement.run(
        task.id,
        sessionId,
        task.title,
        canonicalJson({ verification: task.verification }),
        now + index,
      );
    }
    const link = this.database.prepare(
      "INSERT INTO task_dependencies (task_id,depends_on) VALUES (?,?)",
    );
    for (const task of plan.tasks)
      for (const dep of task.dependencies ?? []) link.run(task.id, dep);
    for (const { taskId, ...detail } of guidance) {
      const note = prepareChange(
        this.database,
        {
          action: "add",
          id: randomUUID(),
          sessionId,
          planSeq: event.seq,
          taskId,
          ...plannerGuidanceSchema.parse(detail),
        },
        "orchestrator",
      );
      if (note) this.appendEventLocked(sessionId, agentRunId, "WORKFLOW_NOTE", note);
    }
    return event;
  }

  conversationBeforeBinding(id: string): string {
    const reviewed = this.database
      .prepare(
        "SELECT i.objective,i.acceptance FROM workspace_submissions s JOIN work_members m USING(request_id) JOIN work_items i ON i.id=m.item_id WHERE s.session_id=? AND s.digest LIKE 'promote:%'",
      )
      .get(id);
    if (reviewed)
      return String(reviewed.objective) + "\n\n驗收條件\n" + String(reviewed.acceptance);
    const rows = this.database
      .prepare(
        `SELECT json_extract(payload_json,'$.role') as role, json_extract(payload_json,'$.content') as content FROM events WHERE session_id=? AND event_type='SESSION_CHAT' AND seq < (SELECT MIN(seq) FROM events WHERE session_id=? AND event_type='SESSION_REPOSITORY_ATTACHED') AND json_extract(payload_json,'$.failed') IS NULL ORDER BY seq DESC LIMIT 40`,
      )
      .all(id, id);
    return rows
      .reverse()
      .map((r) => `${r.role}: ${r.content}`)
      .join("\n")
      .slice(-24000);
  }

  sessionMessages(sessionId: string, beforeSeq?: number, afterSeq?: number) {
    const forward = afterSeq !== undefined;
    const rows = this.database
      .prepare(
        `SELECT * FROM events WHERE session_id = ? AND event_type = 'SESSION_CHAT'
       AND (json_extract(payload_json,'$.role') != 'assistant' OR
         (COALESCE(json_extract(payload_json,'$.presentation'),'chat') != 'activity' AND json_extract(payload_json,'$.content') != ?))
       AND seq ${forward ? ">" : "<"} ? ORDER BY seq ${forward ? "ASC" : "DESC"} LIMIT 51`,
      )
      .all(
        sessionId,
        steeringReceipt(sessionId),
        forward ? afterSeq : (beforeSeq ?? Number.MAX_SAFE_INTEGER),
      ) as EventRow[];
    const more = rows.length > 50;
    const events = rows.slice(0, 50);
    if (!forward) events.reverse();
    return {
      messages: events.map((row) => {
        const event = this.eventFromRow(row);
        if (event.payload.role === "user" && event.payload.attachmentDigest) {
          const { attachmentDigest: _private, ...payload } = event.payload;
          return { ...event, payload };
        }
        if (event.payload.role === "assistant" && typeof event.payload.content === "string") {
          return {
            ...event,
            payload: { ...event.payload, content: chatReplyText(event.payload.content) },
          };
        }
        return event;
      }),
      more,
    };
  }

  // Multiple gateway processes may share this database. Reserve the user
  // event under the same write lock as the lookup, before any model call.
  beginChatTurn(
    sessionId: string,
    run: string,
    sourceClient: "WEB" | "VSCODE" | "ACP",
    input: {
      messageId: string;
      content: string;
      attachments?: ChatAttachmentSummary[];
      attachmentDigest?: string;
    },
  ) {
    return this.transaction(() => {
      const previous = this.findChatTurn(sessionId, input.messageId);
      if (previous.length) return { previous };
      const user = this.appendEventLocked(
        sessionId,
        run,
        "SESSION_CHAT",
        { ...input, role: "user" },
        { sourceClient },
      );
      return { user };
    });
  }

  findChatTurn(sessionId: string, messageId: string): EventRecord[] {
    const rows = this.database
      .prepare(
        "SELECT * FROM events WHERE session_id = ? AND event_type = 'SESSION_CHAT' AND json_extract(payload_json,'$.messageId') = ? ORDER BY seq",
      )
      .all(sessionId, messageId) as EventRow[];
    return rows.map((row) => this.eventFromRow(row));
  }

  workspaceActivity(sessionId: string, afterSeq?: number): EventRecord[] {
    const rows = this.database
      .prepare(
        `SELECT * FROM events WHERE session_id = ? AND seq > ?
       AND event_type IN ('SESSION_CHAT','USER_STEERED','REVIEW_COMMENTED','APPROVAL_RESOLVED')
       ORDER BY seq ${afterSeq === undefined ? "DESC" : "ASC"} LIMIT 100`,
      )
      .all(sessionId, afterSeq ?? 0) as EventRow[];
    if (afterSeq === undefined) rows.reverse();
    return rows.map((row) => this.eventFromRow(row));
  }

  latestEventSequence(sessionId: string): number {
    const row = this.database
      .prepare("SELECT MAX(seq) AS seq FROM events WHERE session_id=?")
      .get(sessionId);
    return Number(row?.seq ?? 0);
  }

  diagnosticEvents(sessionId: string): DiagnosticEvent[] {
    return this.database
      .prepare(
        `SELECT seq, created_at AS createdAt, event_type AS eventType, source_client AS sourceClient
       FROM events WHERE session_id=? AND event_type != 'SESSION_CHAT' ORDER BY seq DESC LIMIT 60`,
      )
      .all(sessionId) as DiagnosticEvent[];
  }

  reviewComments(sessionId: string, sha: string, file?: string): EventRecord[] {
    const rows = this.database
      .prepare(
        "SELECT * FROM events WHERE session_id = ? AND event_type = 'REVIEW_COMMENTED' AND checkpoint_sha = ? AND (? IS NULL OR json_extract(payload_json, '$.file') = ?) ORDER BY seq",
      )
      .all(sessionId, sha, file ?? null, file ?? null) as EventRow[];
    return rows.map((row) => this.eventFromRow(row));
  }

  // Each claimed task (including a retry) has its own orchestrator run.
  // Group on that run, never on a reused task ID or a sliding window of events.
  refinementReport(sessionId: string): RefinementReport | null {
    this.getSession(sessionId);
    const latest = this.database
      .prepare(`SELECT r.parent_run_id AS parent FROM events e
      JOIN agent_runs r ON r.id=e.agent_run_id AND r.session_id=e.session_id
      WHERE e.session_id=? AND e.event_type='HARNESS2_TRIAL'
      ORDER BY e.session_seq DESC LIMIT 1`)
      .get(sessionId) as { parent: string } | undefined;
    if (!latest) return null;
    const rows = this.database
      .prepare(`SELECT e.* FROM events e
      JOIN agent_runs r ON r.id=e.agent_run_id AND r.session_id=e.session_id
      WHERE e.session_id=? AND ((e.event_type='HARNESS2_TRIAL' AND r.parent_run_id=?)
       OR (e.event_type='HARNESS2_ADOPTED' AND r.id=?))
      ORDER BY e.session_seq LIMIT 13`)
      .all(sessionId, latest.parent, latest.parent) as EventRow[];
    const events = rows.map((row) => this.eventFromRow(row));
    const trials = events.filter((e) => e.eventType === "HARNESS2_TRIAL");
    const first = trials[0]?.payload;
    const adopted = events.find((e) => e.eventType === "HARNESS2_ADOPTED")?.payload;
    const winner = trials.find((t) => t.seq === adopted?.selected);
    if (
      !first ||
      events.some((e) =>
        ["task", "base", "library", "mode", "k", "seed"].some(
          (key) => e.payload[key] !== first[key],
        ),
      ) ||
      (adopted &&
        (!winner?.payload.approved ||
          winner.payload.phase !== "compose" ||
          adopted.attempts !== trials.length))
    )
      throw new StoreError("inconsistent Harness² trial history");
    return refinementReportSchema.parse({
      mode: first.mode,
      k: first.k,
      trials: trials.map(
        ({ payload: { phase, lane, tactics, outcome, tokens, failures, ms } }) => ({
          phase,
          lane,
          tactics,
          outcome,
          tokens,
          failures,
          ms,
        }),
      ),
      comparison: adopted?.comparison ?? null,
      selectedLane: winner?.payload.lane ?? null,
      supported: adopted?.supported ?? [],
    });
  }

  harnessLibrary(library: string): EventRecord[] {
    const rows = this.database
      .prepare(
        `SELECT * FROM events WHERE event_type='HARNESS2_ADOPTED'
       AND json_extract(payload_json,'$.library')=? ORDER BY seq DESC LIMIT 8`,
      )
      .all(library) as EventRow[];
    return rows.map((row) => this.eventFromRow(row));
  }

  harnessTrialUsage(runId: string) {
    const usage = this.database
      .prepare(
        `SELECT COALESCE(SUM(prompt_tokens+completion_tokens),0) AS tokens FROM agent_runs WHERE id=? OR parent_run_id=?`,
      )
      .get(runId, runId) as { tokens: number };
    const failures = this.database
      .prepare(
        `SELECT COUNT(*) AS failures FROM events WHERE agent_run_id IN
        (SELECT id FROM agent_runs WHERE id=? OR parent_run_id=?) AND
        (event_type IN ('KERNEL_FAILURE','MODEL_RESPONSE_REJECTED') OR
        (event_type='TOOL_RESULT' AND json_extract(payload_json,'$.ok')=0))`,
      )
      .get(runId, runId) as { failures: number };
    return { tokens: usage.tokens, failures: failures.failures };
  }

  // Recovery is a query over the durable ledger, not a page of UI history.
  // Never rewind an older orphan over a subsequent root mutation.
  pendingRootPatch(sessionId: string): EventRecord | undefined {
    const row = this.database
      .prepare(`
      WITH latest AS (
        SELECT * FROM events WHERE session_id=? AND event_type='TOOL_PROPOSED'
          AND json_extract(payload_json,'$.tool')='apply_patch'
          AND json_type(payload_json,'$.worktreePath') IS NULL
        ORDER BY seq DESC LIMIT 1
      )
      SELECT p.* FROM latest p WHERE NOT EXISTS (
        SELECT 1 FROM events e WHERE e.session_id=p.session_id AND e.seq>p.seq
          AND e.event_type='TOOL_RESULT'
          AND json_extract(e.payload_json,'$.toolCallId')=json_extract(p.payload_json,'$.toolCallId')
      )`)
      .get(sessionId) as EventRow | undefined;
    return row ? this.eventFromRow(row) : undefined;
  }

  listEvents(sessionId: string, afterSeq = 0, limit = 500): EventRecord[] {
    const rows = this.database
      .prepare(
        `SELECT * FROM events
         WHERE session_id = ? AND seq > ?
         ORDER BY seq
         LIMIT ?`,
      )
      .all(sessionId, afterSeq, Math.max(1, Math.min(limit, 1_000))) as EventRow[];
    return rows.map((row) => this.eventFromRow(row));
  }

  createAgentRun(input: CreateAgentRunInput): string {
    const runId = randomUUID();
    const now = Date.now();
    const leaseExpiresAt = input.leaseDurationMs ? now + input.leaseDurationMs : null;
    this.database
      .prepare(
        `INSERT INTO agent_runs (
          id, session_id, parent_run_id, role, worktree_path, model_id,
          prompt_tokens, cached_tokens, completion_tokens, wall_time_ms,
          status, lease_expires_at, last_heartbeat_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 'running', ?, ?, ?)`,
      )
      .run(
        runId,
        input.sessionId,
        input.parentRunId ?? null,
        input.role,
        input.worktreePath ?? null,
        input.modelId,
        leaseExpiresAt,
        input.leaseDurationMs ? now : null,
        now,
      );
    return runId;
  }

  addRunUsage(
    runId: string,
    usage: { promptTokens: number; cachedTokens: number; completionTokens: number },
  ) {
    const values = [usage.promptTokens, usage.cachedTokens, usage.completionTokens];
    if (values.some((v) => !Number.isSafeInteger(v) || v < 0))
      throw new StoreError("Invalid model usage");
    const update = this.database
      .prepare(`UPDATE agent_runs SET prompt_tokens=prompt_tokens+?,
       cached_tokens=cached_tokens+?, completion_tokens=completion_tokens+? WHERE id=? AND status='running'`)
      .run(...values, runId);
    if (update.changes !== 1) throw new StoreError("Cannot charge an inactive agent run");
  }

  finishAgentRun(
    runId: string,
    result: {
      status: "completed" | "failed";
      wallTimeMs: number;
      promptTokens?: number;
      cachedTokens?: number;
      completionTokens?: number;
    },
  ): void {
    const update = this.database
      .prepare(
        `UPDATE agent_runs
         SET status = ?, lease_expires_at = NULL, wall_time_ms = ?, prompt_tokens = MAX(prompt_tokens, ?),
           cached_tokens = MAX(cached_tokens, ?), completion_tokens = MAX(completion_tokens, ?)
         WHERE id = ?`,
      )
      .run(
        result.status,
        Math.max(0, result.wallTimeMs),
        Math.max(0, result.promptTokens ?? 0),
        Math.max(0, result.cachedTokens ?? 0),
        Math.max(0, result.completionTokens ?? 0),
        runId,
      );
    if (update.changes !== 1) {
      throw new StoreError(`agent run ${JSON.stringify(runId)} was not found`);
    }
  }

  saveCheckpoint(checkpoint: CheckpointRecord, agentRunId: string): CheckpointRecord {
    return this.transaction(() => {
      this.database
        .prepare(
          `INSERT INTO checkpoints (
            id, session_id, sha, parent_sha, tree_sha, label,
            event_seq, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
        )
        .run(
          checkpoint.id,
          checkpoint.sessionId,
          checkpoint.sha,
          checkpoint.parentSha,
          checkpoint.treeSha,
          checkpoint.label,
          checkpoint.createdAt,
        );
      const event = this.appendEventLocked(
        checkpoint.sessionId,
        agentRunId,
        "CHECKPOINT_CREATED",
        {
          checkpointId: checkpoint.id,
          sha: checkpoint.sha,
          treeSha: checkpoint.treeSha,
          label: checkpoint.label,
        },
        { checkpointSha: checkpoint.sha },
      );
      this.database
        .prepare("UPDATE checkpoints SET event_seq = ? WHERE id = ?")
        .run(event.seq, checkpoint.id);
      return checkpointSchema.parse({ ...checkpoint, eventSeq: event.seq });
    });
  }

  getCheckpoint(sessionId: string, checkpointSha: string): CheckpointRecord {
    const row = this.database
      .prepare(
        `SELECT * FROM checkpoints
         WHERE session_id = ? AND sha = ?
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(sessionId, checkpointSha) as CheckpointRow | undefined;
    if (!row) {
      throw new StoreError(
        `checkpoint ${JSON.stringify(checkpointSha)} does not belong to session ${JSON.stringify(sessionId)}`,
      );
    }
    return this.checkpointFromRow(row);
  }

  listCheckpoints(sessionId: string): CheckpointRecord[] {
    const rows = this.database
      .prepare("SELECT * FROM checkpoints WHERE session_id = ? ORDER BY created_at, rowid")
      .all(sessionId) as CheckpointRow[];
    return rows.map((row) => this.checkpointFromRow(row));
  }

  currentPlanSeq(sessionId: string) {
    const row = this.database
      .prepare("SELECT MAX(seq) n FROM events WHERE session_id=? AND event_type='PLAN_CREATED'")
      .get(sessionId);
    return Number(row?.n ?? 0);
  }

  workflowInbox(sessionId: string) {
    return plannedInbox(this.database, sessionId);
  }
  setWorkflowGate(
    input: Extract<WorkflowRequest, { action: "gate" }>,
    sourceClient: "WEB" | "VSCODE",
  ) {
    this.transaction(() => {
      const { sessionId, taskId, planSeq, held, version } = input;
      const view = this.workflowInbox(sessionId);
      const current = view.gates.get(taskId);
      const eligible = this.database
        .prepare(
          "SELECT 1 FROM tasks t JOIN sessions s ON s.id=t.session_id WHERE t.session_id=? AND t.id=? AND t.status='PENDING' AND t.attempt=? AND s.status IN ('RUNNING','WAITING_APPROVAL')",
        )
        .get(sessionId, taskId, input.attempt);
      if (
        !eligible ||
        view.planSeq !== planSeq ||
        (current?.version ?? 0) !== version ||
        (current?.held ?? false) === held
      )
        throw new WorkflowConflictError("派工狀態已改變，請重新整理。");
      this.appendEventLocked(
        sessionId,
        this.getOrchestratorRunId(sessionId),
        "WORKFLOW_GATE",
        { taskId, held },
        { sourceClient },
      );
    });
  }
  changeGuidance(
    input: Exclude<WorkflowRequest, { action: "read" | "gate" }>,
    sourceClient: "WEB" | "VSCODE",
  ) {
    this.transaction(() => {
      const note = prepareChange(this.database, input, sourceClient);
      if (note)
        this.appendEventLocked(
          input.sessionId,
          this.getOrchestratorRunId(input.sessionId),
          "WORKFLOW_NOTE",
          note,
          { sourceClient },
        );
    });
  }

  listTasks(sessionId: string): TaskRecord[] {
    const rows = this.database
      .prepare("SELECT * FROM tasks WHERE session_id = ? ORDER BY updated_at, id")
      .all(sessionId) as TaskRow[];
    return rows.map((row) => {
      const dependencyRows = this.database
        .prepare("SELECT depends_on FROM task_dependencies WHERE task_id = ? ORDER BY depends_on")
        .all(row.id) as { depends_on: string }[];
      const artifact = row.artifact_json ? JSON.parse(row.artifact_json) : null;
      if (artifact) delete artifact._pendingHandoffs;
      return taskSchema.parse({
        id: row.id,
        sessionId: row.session_id,
        assignedRunId: row.assigned_run_id,
        title: row.title,
        status: row.status,
        artifact,
        attempt: row.attempt,
        error: row.error,
        dependencies: dependencyRows.map(({ depends_on }) => depends_on),
        leaseExpiresAt: row.lease_expires_at,
        updatedAt: row.updated_at,
      });
    });
  }

  // Persist only the verified winner's bounded advice, in the transaction that
  // makes its dependents eligible. Never expose a rejected payload in events.
  private deliverHandoffs(sessionId: string, taskId: string, runId: string, input: unknown) {
    const reject = (reason: string) =>
      this.appendEventLocked(sessionId, runId, "WORKFLOW_HANDOFF_REJECTED", { taskId, reason });
    const parsed = handoffsSchema.safeParse(input);
    if (!parsed.success) {
      reject("invalid");
      return;
    }
    const planSeq = this.workflowInbox(sessionId).planSeq;
    const target = this.database.prepare(
      "SELECT 1 FROM task_dependencies d JOIN tasks t ON t.id=d.task_id WHERE d.depends_on=? AND t.id=? AND t.session_id=?",
    );
    for (const item of parsed.data) {
      if (!target.get(taskId, item.taskId, sessionId)) {
        reject("not-dependent");
        continue;
      }
      try {
        const note = prepareChange(
          this.database,
          { action: "add", ...item, sessionId, planSeq, id: randomUUID() },
          "coder",
          taskId,
        );
        if (note) this.appendEventLocked(sessionId, runId, "WORKFLOW_NOTE", note);
      } catch (e) {
        if (!(e instanceof WorkflowConflictError)) throw e;
        reject("ineligible-or-full");
      }
    }
  }

  // Look up the most recently completed owner, including independent branches.
  // A new plan replaces the task rows, leaving its predecessor's history intact.
  lastCompletedTask(sessionId: string) {
    const row = this.database
      .prepare(`SELECT e.* FROM events e
      JOIN tasks t ON t.session_id=e.session_id AND t.assigned_run_id=e.agent_run_id
      WHERE e.session_id=? AND e.event_type='TASK_UPDATED' AND t.status='DONE'
        AND json_extract(e.payload_json,'$.status')='DONE' AND json_extract(e.payload_json,'$.taskId')=t.id
      ORDER BY e.session_seq DESC LIMIT 1`)
      .get(sessionId) as EventRow | undefined;
    return row ? this.eventFromRow(row) : undefined;
  }

  updateTask(
    taskId: string,
    sessionId: string,
    status: TaskStatus,
    agentRunId: string,
    options: {
      artifact?: Record<string, unknown>;
      error?: string;
      handoffs?: { runId: string; items: unknown };
      verifiedHead?: string;
      promotedTree?: string;
      checkpointMismatch?: boolean;
    } = {},
  ): EventRecord {
    return this.transaction(() => {
      const current = this.database
        .prepare("SELECT artifact_json FROM tasks WHERE id = ? AND session_id = ?")
        .get(taskId, sessionId) as { artifact_json: string | null } | undefined;
      if (!current) {
        throw new StoreError(
          `task ${JSON.stringify(taskId)} does not belong to session ${JSON.stringify(sessionId)}`,
        );
      }
      const existingArtifact = current.artifact_json
        ? (JSON.parse(current.artifact_json) as Record<string, unknown>)
        : {};
      delete existingArtifact._pendingHandoffs;
      const mergedArtifact =
        options.artifact || Object.keys(existingArtifact).length > 0
          ? { ...existingArtifact, ...(options.artifact ?? {}) }
          : null;
      const update = this.database
        .prepare(
          `UPDATE tasks
           SET status = ?, assigned_run_id = ?, artifact_json = ?,
             lease_expires_at = NULL, error = ?, updated_at = ?
           WHERE id = ? AND session_id = ? AND assigned_run_id = ? AND status = 'IN_PROGRESS'`,
        )
        .run(
          status,
          agentRunId,
          mergedArtifact ? canonicalJson(mergedArtifact) : null,
          options.error ?? null,
          Date.now(),
          taskId,
          sessionId,
          agentRunId,
        );
      if (update.changes !== 1) {
        throw new StoreError("Task lease was lost");
      }
      if (status === "DONE" && options.handoffs) {
        const run = this.getAgentRun(options.handoffs.runId);
        if (
          run.sessionId !== sessionId ||
          run.parentRunId !== agentRunId ||
          run.role !== "coder" ||
          run.status !== "completed"
        )
          throw new StoreError("Invalid handoff source");
        this.deliverHandoffs(sessionId, taskId, run.id, options.handoffs.items);
      }
      return this.appendEventLocked(sessionId, agentRunId, "TASK_UPDATED", {
        taskId,
        status,
        ...(options.error ? { error: options.error } : {}),
        ...(options.verifiedHead ? { verifiedHead: options.verifiedHead } : {}),
        ...(options.promotedTree ? { promotedTree: options.promotedTree } : {}),
        ...(options.checkpointMismatch ? { checkpointMismatch: true } : {}),
      });
    });
  }

  getOrchestratorRunId(sessionId: string): string {
    const row = this.database
      .prepare(
        `SELECT id FROM agent_runs
         WHERE session_id = ? AND role = 'orchestrator'
         ORDER BY created_at,rowid
         LIMIT 1`,
      )
      .get(sessionId) as { id: string } | undefined;
    if (!row) {
      throw new StoreError(`session ${JSON.stringify(sessionId)} has no orchestrator run`);
    }
    return row.id;
  }

  listAgentRuns(sessionId: string): AgentRunRecord[] {
    const rows = this.database
      .prepare("SELECT * FROM agent_runs WHERE session_id = ? ORDER BY created_at,rowid")
      .all(sessionId) as AgentRunRow[];
    return rows.map((row) =>
      agentRunSchema.parse({
        id: row.id,
        sessionId: row.session_id,
        parentRunId: row.parent_run_id,
        role: row.role,
        worktreePath: row.worktree_path,
        modelId: row.model_id,
        promptTokens: row.prompt_tokens,
        cachedTokens: row.cached_tokens,
        completionTokens: row.completion_tokens,
        wallTimeMs: row.wall_time_ms,
        status: row.status,
        leaseExpiresAt: row.lease_expires_at,
        lastHeartbeatAt: row.last_heartbeat_at,
        createdAt: row.created_at,
      }),
    );
  }

  getAgentRun(runId: string): AgentRunRecord {
    const row = this.database.prepare("SELECT * FROM agent_runs WHERE id = ?").get(runId) as
      | AgentRunRow
      | undefined;
    if (!row) {
      throw new StoreError(`agent run ${JSON.stringify(runId)} was not found`);
    }
    return this.agentRunFromRow(row);
  }

  updateAgentRunWorktree(runId: string, worktreePath: string): void {
    const update = this.database
      .prepare("UPDATE agent_runs SET worktree_path = ? WHERE id = ?")
      .run(worktreePath, runId);
    if (update.changes !== 1) {
      throw new StoreError(`agent run ${JSON.stringify(runId)} was not found`);
    }
  }

  reviewBatchReceipt(
    sessionId: string,
    batch: ReviewBatch,
    content: string,
  ): SteeringMessage | undefined {
    const row = this.database
      .prepare(
        `SELECT * FROM events WHERE session_id=? AND event_type='USER_STEERED'
       AND json_extract(payload_json, '$.reviewBatch.requestId')=? LIMIT 1`,
      )
      .get(sessionId, batch.requestId) as EventRow | undefined;
    if (!row) return;
    const prior = this.eventFromRow(row).payload;
    const saved = reviewBatchSchema.parse(prior.reviewBatch);
    if (
      saved.sha !== batch.sha ||
      JSON.stringify(saved.noteSeqs) !== JSON.stringify(batch.noteSeqs) ||
      prior.content !== content
    ) {
      throw new WorkflowConflictError("此審查批次識別碼已用於不同的指引。");
    }
    const message = this.database
      .prepare(
        `SELECT id, session_id AS sessionId, source_client AS sourceClient, content,
       consumed_at AS consumedAt, created_at AS createdAt FROM steering_messages
       WHERE session_id=? AND id=?`,
      )
      .get(sessionId, z.string().uuid().parse(prior.steeringId));
    if (!message) throw new StoreError("Missing review batch receipt");
    return steeringMessageSchema.parse(message);
  }

  appendSteering(
    sessionId: string,
    sourceClient: "OPEN_WEBUI" | "WEB" | "VSCODE" | "SYSTEM",
    content: string,
    displayContent = content,
    origin?: { name: string; source: string } | { reviewBatch: ReviewBatch },
  ): SteeringMessage {
    const id = randomUUID();
    const createdAt = Date.now();
    return this.transaction(() => {
      const reviewBatch = origin && "reviewBatch" in origin ? origin.reviewBatch : undefined;
      const skill = origin && "name" in origin ? origin : undefined;
      if (reviewBatch) {
        if (sourceClient !== "WEB" || content !== displayContent) {
          throw new WorkflowConflictError("Invalid review batch origin");
        }
        // Recheck after BEGIN IMMEDIATE. The HTTP lookup can race another server.
        const prior = this.reviewBatchReceipt(sessionId, reviewBatch, content);
        if (prior) return prior;
        if (this.getSession(sessionId).status === "COMPLETED") {
          throw new WorkflowConflictError("completed sessions cannot accept steering");
        }
      }
      if (skill) {
        // Multiple clients may submit through separate SQLite connections.
        // A changed body is a new input even with the same name and source.
        const prior = this.pendingSteering(sessionId).find(
          (item) =>
            item.name === skill.name && item.source === skill.source && item.content === content,
        );
        if (prior) {
          const original = this.listSteering(sessionId, true).find((item) => item.id === prior.id);
          if (!original) throw new Error("Missing pending skill receipt");
          return original;
        }
      }
      this.database
        .prepare(
          `INSERT INTO steering_messages (
            id, session_id, source_client, content, consumed_at, created_at
          ) VALUES (?, ?, ?, ?, NULL, ?)`,
        )
        .run(id, sessionId, sourceClient, content, createdAt);
      if (skill)
        this.database
          .prepare("INSERT INTO steering_skills (steering_id, name, source) VALUES (?, ?, ?)")
          .run(id, skill.name, skill.source);
      this.appendEventLocked(
        sessionId,
        this.getOrchestratorRunId(sessionId),
        "USER_STEERED",
        {
          steeringId: id,
          sourceClient,
          content: displayContent,
          ...(reviewBatch ? { reviewBatch } : {}),
        },
        { sourceClient },
      );
      return steeringMessageSchema.parse({
        id,
        sessionId,
        sourceClient,
        content,
        consumedAt: null,
        createdAt,
      });
    });
  }

  // Origin is assigned by the server. Never classify a user's text by its XML appearance.
  pendingSteering(sessionId: string) {
    return this.database
      .prepare(
        `SELECT m.id, m.content, s.name, s.source FROM steering_messages m
         LEFT JOIN steering_skills s ON s.steering_id=m.id
         WHERE m.session_id=? AND m.consumed_at IS NULL ORDER BY m.created_at, m.rowid`,
      )
      .all(sessionId) as {
      id: string;
      content: string;
      name: string | null;
      source: string | null;
    }[];
  }

  steeringIntent(sessionId: string) {
    return this.pendingSteering(sessionId)
      .filter((item) => item.name === null)
      .map((item) => item.content);
  }

  listSteering(sessionId: string, onlyUnconsumed = false): SteeringMessage[] {
    const rows = this.database
      .prepare(
        `SELECT * FROM steering_messages
         WHERE session_id = ? ${onlyUnconsumed ? "AND consumed_at IS NULL" : ""}
         ORDER BY created_at`,
      )
      .all(sessionId) as {
      id: string;
      session_id: string;
      source_client: string;
      content: string;
      consumed_at: number | null;
      created_at: number;
    }[];
    return rows.map((row) =>
      steeringMessageSchema.parse({
        id: row.id,
        sessionId: row.session_id,
        sourceClient: row.source_client,
        content: row.content,
        consumedAt: row.consumed_at,
        createdAt: row.created_at,
      }),
    );
  }

  consumeSteering(ids: string[]): void {
    if (ids.length === 0) {
      return;
    }
    const placeholders = ids.map(() => "?").join(", ");
    this.database
      .prepare(
        `UPDATE steering_messages SET consumed_at = ?
         WHERE id IN (${placeholders}) AND consumed_at IS NULL`,
      )
      .run(Date.now(), ...ids);
  }

  renewAgentRunLease(runId: string, leaseDurationMs: number): AgentRunRecord {
    const now = Date.now();
    const update = this.database
      .prepare(
        `UPDATE agent_runs
         SET lease_expires_at = ?, last_heartbeat_at = ?
         WHERE id = ? AND status = 'running'`,
      )
      .run(now + leaseDurationMs, now, runId);
    if (update.changes !== 1) {
      throw new StoreError(`running agent run ${JSON.stringify(runId)} was not found`);
    }
    const row = this.database
      .prepare("SELECT * FROM agent_runs WHERE id = ?")
      .get(runId) as AgentRunRow;
    return this.agentRunFromRow(row);
  }

  isSessionPaused(sessionId: string) {
    const last = this.database
      .prepare(`SELECT event_type FROM events WHERE session_id=?
      AND event_type IN ('SESSION_PAUSED','SESSION_RESUMED','SESSION_CANCELLED','ANSWER_NOW_REQUESTED')
      ORDER BY session_seq DESC LIMIT 1`)
      .get(sessionId);
    return last?.event_type === "SESSION_PAUSED";
  }

  nextReadyTaskId(sessionId: string): string | undefined {
    const row = this.database.prepare(readyTaskSql("?")).get(sessionId);
    return row ? String(row.id) : undefined;
  }

  hasDispatchableWork(session: Session): boolean {
    return this.nextDispatch(session, "automatic") !== null;
  }

  private nextDispatch(session: Session, followUps: "automatic" | "explicit" | "none") {
    if (session.workflowMode !== "ACT" || session.status !== "RUNNING" || !session.plan)
      return null;
    if (this.isSessionPaused(session.id)) return null;
    const id = this.nextReadyTaskId(session.id);
    if (id) return { kind: "task" as const, id };
    if (
      followUps !== "none" &&
      this.database.prepare(queuedFollowUpSql("?", followUps === "automatic")).get(session.id)
    )
      return { kind: "queued" as const };
    return null;
  }

  claimReadyTask(
    sessionId: string,
    runId: string,
    leaseDurationMs: number,
    followUps: boolean | "automatic" = false,
  ): TaskRecord | null {
    return this.transaction(() => {
      const next = this.nextDispatch(
        this.getSession(sessionId),
        followUps === "automatic" ? "automatic" : followUps ? "explicit" : "none",
      );
      if (!next) return null;
      let id: string;
      // A hold or blocked prerequisite must not dispatch queued work. Consume the
      // prompt, materialize the step and lease it in this same transaction.
      if (next.kind === "queued") {
        const queued = this.dequeueLocked(sessionId);
        if (!queued) return null;
        id = this.appendFollowUpLocked(sessionId, queued.content);
      } else id = next.id;
      this.database
        .prepare(
          `UPDATE tasks
           SET status = 'IN_PROGRESS', assigned_run_id = ?, attempt = attempt + 1,
             lease_expires_at = ?, error = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(runId, Date.now() + leaseDurationMs, Date.now(), id);
      const event = this.appendEventLocked(sessionId, runId, "TASK_CLAIMED", {
        taskId: id,
        leaseDurationMs,
      });
      this.database
        .prepare("UPDATE tasks SET updated_at = ? WHERE id = ?")
        .run(event.createdAt, id);
      return this.listTasks(sessionId).find((task) => task.id === id) ?? null;
    });
  }

  heartbeatTask(taskId: string, runId: string, leaseDurationMs: number): void {
    this.transaction(() => {
      const now = Date.now();
      const until = now + leaseDurationMs;
      const claimed = this.database
        .prepare(
          "UPDATE tasks SET lease_expires_at=? WHERE id=? AND assigned_run_id=? AND status='IN_PROGRESS'",
        )
        .run(until, taskId, runId);
      if (!claimed.changes) throw new StoreError("Task lease was lost");
      this.database
        .prepare(
          `WITH RECURSIVE owned(id) AS (
           SELECT id FROM agent_runs WHERE id=? AND status='running'
           UNION ALL SELECT r.id FROM agent_runs r JOIN owned ON r.parent_run_id=owned.id
         ) UPDATE agent_runs SET lease_expires_at=?,last_heartbeat_at=?
         WHERE id IN (SELECT id FROM owned) AND status='running' AND lease_expires_at IS NOT NULL`,
        )
        .run(runId, until, now);
    });
  }

  listExpiredAgentRuns(now = Date.now()): AgentRunRecord[] {
    const rows = this.database
      .prepare(
        `SELECT * FROM agent_runs
         WHERE status = 'running'
           AND lease_expires_at IS NOT NULL
           AND lease_expires_at <= ?
         ORDER BY lease_expires_at`,
      )
      .all(now) as AgentRunRow[];
    return rows.map((row) => this.agentRunFromRow(row));
  }

  // Effects are fenced by the owning lease. The journal contains identifiers
  // only, never arguments, patches or unvalidated handoff text.
  markTaskEffect(
    task: TaskRecord,
    commit?: { checkpoint: CheckpointRecord; coderId: string; handoffs?: unknown },
  ) {
    return this.transaction(() => {
      const owner = task.assignedRunId;
      const session = this.getSession(task.sessionId);
      if (
        !owner ||
        session.workflowMode !== "ACT" ||
        session.status !== "RUNNING" ||
        !this.database
          .prepare(`SELECT 1 FROM tasks t JOIN agent_runs a ON a.id=t.assigned_run_id
            WHERE t.id=? AND t.session_id=? AND t.status='IN_PROGRESS' AND a.status='running'
            AND a.id=? AND t.attempt=? AND min(t.lease_expires_at,a.lease_expires_at)>?`)
          .get(task.id, task.sessionId, owner, task.attempt, Date.now())
      )
        throw new StoreError("Task lease was lost");
      const previous = this.pendingTaskEffect(owner);
      if (!commit && previous?.eventType === "TASK_EFFECT_STARTED") return;
      const scope = {
        taskId: task.id,
        attempt: task.attempt,
        planSeq: this.currentPlanSeq(task.sessionId),
      };
      if (!commit) {
        this.appendEventLocked(task.sessionId, owner, "TASK_EFFECT_STARTED", scope);
        return;
      }
      const coder = this.getAgentRun(commit.coderId);
      if (
        coder.sessionId !== task.sessionId ||
        coder.parentRunId !== owner ||
        coder.role !== "coder" ||
        commit.checkpoint.sessionId !== task.sessionId
      )
        throw new StoreError("Invalid commit owner");
      if (commit.handoffs !== undefined) {
        const parsed = handoffsSchema.safeParse(commit.handoffs);
        this.database
          .prepare(`UPDATE tasks SET artifact_json=json_set(coalesce(artifact_json,'{}'),
          '$._pendingHandoffs',json(?)) WHERE id=?`)
          .run(canonicalJson(parsed.success ? parsed.data : null), task.id);
      } else {
        this.database
          .prepare(
            "UPDATE tasks SET artifact_json=json_remove(artifact_json,'$._pendingHandoffs') WHERE id=?",
          )
          .run(task.id);
      }
      const nonce = randomUUID();
      this.appendEventLocked(task.sessionId, owner, "TASK_COMMIT_INTENT", {
        ...scope,
        nonce,
        checkpoint: commit.checkpoint.sha,
        coderId: coder.id,
        steering: this.listSteering(task.sessionId, true).map((m) => m.id),
      });
      return nonce;
    });
  }

  pendingTaskEffect(runId: string) {
    const row = this.database
      .prepare(`SELECT * FROM events WHERE session_id=(SELECT session_id FROM agent_runs WHERE id=?) AND agent_run_id=?
      AND event_type IN ('TASK_EFFECT_STARTED','TASK_COMMIT_INTENT') ORDER BY session_seq DESC LIMIT 1`)
      .get(runId, runId) as EventRow | undefined;
    return row ? this.eventFromRow(row) : undefined;
  }

  recoverExpiredAgentRun(runId: string, proof?: { seq: number; sha: string }): void {
    this.transaction(() => {
      const row = this.database
        .prepare(
          "SELECT * FROM agent_runs WHERE id = ? AND status = 'running' AND lease_expires_at <= ?",
        )
        .get(runId, Date.now()) as AgentRunRow | undefined;
      if (!row) return;
      const sessionId = row.session_id;
      const task = this.database
        .prepare("SELECT * FROM tasks WHERE assigned_run_id=? AND status='IN_PROGRESS'")
        .get(runId) as TaskRow | undefined;
      const effect = task && this.pendingTaskEffect(runId);
      const payload = effect?.payload;
      const session = this.getSession(sessionId);
      const verified = !!(
        effect &&
        effect.eventType === "TASK_COMMIT_INTENT" &&
        proof?.seq === effect.seq &&
        payload?.taskId === task?.id &&
        payload?.attempt === task?.attempt &&
        payload?.planSeq === this.currentPlanSeq(sessionId) &&
        session.workflowMode === "ACT" &&
        session.status === "RUNNING"
      );
      // A crash after TASK_UPDATED but before finishAgentRun is bookkeeping only.
      const done =
        verified ||
        !!this.database
          .prepare("SELECT 1 FROM tasks WHERE assigned_run_id=? AND status='DONE'")
          .get(runId);
      this.database
        .prepare("UPDATE agent_runs SET status=?, lease_expires_at=NULL WHERE id=?")
        .run(done ? "completed" : "failed", runId);
      if (task) {
        const status = verified ? "DONE" : effect ? "BLOCKED" : "PENDING";
        const error = verified
          ? null
          : effect
            ? "Interrupted effect requires review before retry"
            : "recovered after expired lease";
        const artifact = JSON.parse(task.artifact_json ?? "{}");
        const handoffs = artifact._pendingHandoffs;
        delete artifact._pendingHandoffs;
        if (verified && payload && proof) {
          artifact.recoveredCommit = proof.sha;
          const coderId = String(payload.coderId);
          this.database
            .prepare(`UPDATE agent_runs SET status='completed',lease_expires_at=NULL
            WHERE id=? AND session_id=? AND parent_run_id=? AND role='coder' AND status IN ('running','completed')`)
            .run(coderId, sessionId, runId);
          this.consumeSteering((payload.steering as string[]) ?? []);
          if (handoffs !== undefined) this.deliverHandoffs(sessionId, task.id, coderId, handoffs);
        }
        this.database
          .prepare(`UPDATE tasks SET status=?, assigned_run_id=?, lease_expires_at=NULL,
          error=?,artifact_json=?,updated_at=? WHERE id=? AND assigned_run_id=? AND status='IN_PROGRESS'`)
          .run(
            status,
            status === "PENDING" ? null : runId,
            error,
            Object.keys(artifact).length ? canonicalJson(artifact) : null,
            Date.now(),
            task.id,
            runId,
          );
        this.appendEventLocked(sessionId, runId, "TASK_UPDATED", {
          taskId: task.id,
          status,
          recovered: true,
          ...(verified && proof ? { verifiedHead: proof.sha } : {}),
          ...(error ? { error } : {}),
        });
      }
      this.appendEventLocked(sessionId, runId, "AGENT_RECOVERED", {
        previousStatus: "running",
        reason: verified
          ? "commit_verified"
          : effect
            ? "effect_uncertain"
            : done
              ? "task_completed"
              : "lease_expired",
      });
    });
  }

  private appendEventLocked(
    sessionId: string,
    agentRunId: string,
    eventType: EventType,
    payload: Record<string, unknown>,
    options: EventOptions = {},
  ): EventRecord {
    // Event writes only need the concurrency guard and execution mode. Avoid
    // projecting the first user message and title on every lease/tool event.
    const session = this.database
      .prepare("SELECT execution_mode, version FROM sessions WHERE id=?")
      .get(sessionId) as Pick<SessionRow, "execution_mode" | "version"> | undefined;
    if (!session) throw new StoreError(`session ${JSON.stringify(sessionId)} was not found`);
    if (
      session.execution_mode === "CHAT_ONLY" &&
      !(eventType === "CONTEXT_USAGE_PLANNED" && payload.phase === "chat") &&
      !(
        eventType === "MODEL_RESPONSE_REJECTED" &&
        payload.role === "orchestrator" &&
        (payload.kind === "output-limit" || payload.kind === "stream-incomplete")
      ) &&
      ![
        "SESSION_CHAT",
        "SESSION_CREATED",
        "SESSION_ORGANIZED",
        "THINKING_UPDATED",
        "NODE_ACTIVITY",
        "CONTEXT_POLICY_CHANGED",
        "BUDGET_EXCEEDED",
      ].includes(eventType)
    )
      throw new StoreError("Choose a repository before using coding tools");
    if (options.expectedVersion !== undefined && options.expectedVersion !== session.version) {
      throw new StaleSessionError(
        `session ${JSON.stringify(sessionId)} is at version ${session.version}, expected ${options.expectedVersion}`,
      );
    }
    const payloadJson = canonicalJson(payload);
    const payloadSha256 = createHash("sha256").update(payloadJson).digest("hex");
    const createdAt = Date.now();
    const sessionSeq = session.version + 1;
    const insert = this.database
      .prepare(
        `INSERT INTO events (
          session_id, session_seq, agent_run_id, source_client, event_type,
          checkpoint_sha, payload_json, payload_sha256, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sessionId,
        sessionSeq,
        agentRunId,
        options.sourceClient ?? "SYSTEM",
        eventType,
        options.checkpointSha ?? null,
        payloadJson,
        payloadSha256,
        createdAt,
      );
    const seq = Number(insert.lastInsertRowid);

    const updates: string[] = ["version = ?", "updated_at = ?"];
    const values: SQLInputValue[] = [sessionSeq, createdAt];
    if (options.update?.workflowMode) {
      updates.push("workflow_mode = ?");
      values.push(options.update.workflowMode);
    }
    if (options.update?.status) {
      updates.push("status = ?");
      values.push(options.update.status);
    }
    if (options.update?.plan) {
      updates.push("plan_json = ?");
      values.push(canonicalJson(options.update.plan));
    }
    if (options.update && "lastError" in options.update) {
      updates.push("last_error = ?");
      values.push(options.update.lastError ?? null);
    }
    values.push(sessionId);
    this.database.prepare(`UPDATE sessions SET ${updates.join(", ")} WHERE id = ?`).run(...values);

    const event = eventSchema.parse({
      seq,
      sessionId,
      sessionSeq,
      agentRunId,
      sourceClient: options.sourceClient ?? "SYSTEM",
      eventType,
      checkpointSha: options.checkpointSha ?? null,
      payload: JSON.parse(payloadJson),
      payloadSha256,
      createdAt,
    });
    if (this.pendingEmits) {
      this.pendingEmits.push(event);
    }
    return event;
  }

  // A goal revision, its task mirror and its audit events are one synchronous
  // unit. Nested store writes publish only after the outer commit succeeds.
  goalTransaction<T>(operation: () => T): T {
    return this.transaction(() => {
      const value = operation();
      if (value instanceof Promise) throw new StoreError("Goal writes must be synchronous");
      return value;
    });
  }

  private transaction<T>(operation: () => T): T {
    if (this.pendingEmits !== null) return operation();
    this.database.exec("BEGIN IMMEDIATE");
    this.pendingEmits = [];
    try {
      const result = operation();
      this.database.exec("COMMIT");
      const emitted = this.pendingEmits;
      this.pendingEmits = null;
      for (const event of emitted) {
        for (const listener of [
          ...(this.listeners.get(event.sessionId) ?? []),
          ...(this.listeners.get("*") ?? []),
        ]) {
          try {
            listener(event);
          } catch {
            // Never let a subscriber failure corrupt committed store state.
          }
        }
      }
      return result;
    } catch (error) {
      this.pendingEmits = null;
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  private agentRunFromRow(row: AgentRunRow): AgentRunRecord {
    return agentRunSchema.parse({
      id: row.id,
      sessionId: row.session_id,
      parentRunId: row.parent_run_id,
      role: row.role,
      worktreePath: row.worktree_path,
      modelId: row.model_id,
      promptTokens: row.prompt_tokens,
      cachedTokens: row.cached_tokens,
      completionTokens: row.completion_tokens,
      wallTimeMs: row.wall_time_ms,
      status: row.status,
      leaseExpiresAt: row.lease_expires_at,
      lastHeartbeatAt: row.last_heartbeat_at,
      createdAt: row.created_at,
    });
  }

  private ensureColumn(table: string, column: string, declaration: string): void {
    const columns = this.database.prepare(`PRAGMA table_info(${table})`).all() as {
      name: string;
    }[];
    if (!columns.some((candidate) => candidate.name === column)) {
      this.database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${declaration}`);
    }
  }

  private sessionFromRow(row: SessionRow): Session {
    const organization = organizationFromRow(row);
    const title = organization.title ?? row.automatic_title;
    return sessionSchema.parse({
      id: row.id,
      ...(title ? { title } : {}),
      ...(row.organization_json ? { archived: organization.archived } : {}),
      ...(row.branch_json
        ? { branchFrom: branchFromSchema.parse(JSON.parse(row.branch_json)) }
        : {}),
      externalChatId: row.external_chat_id,
      repoId: row.repo_id,
      repoPath: row.repo_path,
      worktreePath: row.worktree_path,
      executionMode: row.execution_mode,
      workflowMode: row.workflow_mode,
      harnessVersion: row.harness_version,
      status: row.status,
      version: row.version,
      plan: row.plan_json ? planSpecSchema.parse(JSON.parse(row.plan_json)) : null,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  private eventFromRow(row: EventRow): EventRecord {
    return eventSchema.parse({
      seq: row.seq,
      sessionId: row.session_id,
      sessionSeq: row.session_seq,
      agentRunId: row.agent_run_id,
      sourceClient: row.source_client,
      eventType: row.event_type,
      checkpointSha: row.checkpoint_sha,
      payload: JSON.parse(row.payload_json),
      payloadSha256: row.payload_sha256,
      createdAt: row.created_at,
    });
  }

  private checkpointFromRow(row: CheckpointRow): CheckpointRecord {
    return checkpointSchema.parse({
      id: row.id,
      sessionId: row.session_id,
      sha: row.sha,
      parentSha: row.parent_sha,
      treeSha: row.tree_sha,
      label: row.label,
      eventSeq: row.event_seq,
      createdAt: row.created_at,
    });
  }

  upsertGoal(goal: SubGoal): SubGoal {
    const parsed = subGoalSchema.parse(goal);
    this.database
      .prepare(
        `INSERT INTO goals (
          id, session_id, title, acceptance_criteria_json, priority, verifier_agent,
          depends_on_json, status, revision, authored_by, superseded_by,
          verification_note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          acceptance_criteria_json = excluded.acceptance_criteria_json,
          priority = excluded.priority,
          verifier_agent = excluded.verifier_agent,
          depends_on_json = excluded.depends_on_json,
          status = excluded.status,
          revision = excluded.revision,
          superseded_by = excluded.superseded_by,
          verification_note = excluded.verification_note,
          updated_at = excluded.updated_at`,
      )
      .run(
        parsed.id,
        parsed.sessionId,
        parsed.title,
        canonicalJson(parsed.acceptanceCriteria),
        parsed.priority,
        parsed.verifierAgent,
        canonicalJson(parsed.dependsOn),
        parsed.status,
        parsed.revision,
        parsed.authoredBy,
        parsed.supersededBy,
        parsed.verificationNote,
        parsed.createdAt,
        parsed.updatedAt,
      );
    return parsed;
  }

  listGoals(sessionId: string): SubGoal[] {
    const rows = this.database
      .prepare("SELECT * FROM goals WHERE session_id = ? ORDER BY created_at, id")
      .all(sessionId) as {
      id: string;
      session_id: string;
      title: string;
      acceptance_criteria_json: string;
      priority: string;
      verifier_agent: string;
      depends_on_json: string;
      status: string;
      revision: number;
      authored_by: string;
      superseded_by: string | null;
      verification_note: string | null;
      created_at: number;
      updated_at: number;
    }[];
    return rows.map((row) =>
      subGoalSchema.parse({
        id: row.id,
        sessionId: row.session_id,
        title: row.title,
        acceptanceCriteria: JSON.parse(row.acceptance_criteria_json),
        priority: row.priority,
        verifierAgent: row.verifier_agent,
        dependsOn: JSON.parse(row.depends_on_json),
        status: row.status,
        revision: row.revision,
        authoredBy: row.authored_by,
        supersededBy: row.superseded_by,
        verificationNote: row.verification_note,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }),
    );
  }

  getGoal(sessionId: string, goalId: string): SubGoal {
    const goal = this.listGoals(sessionId).find((candidate) => candidate.id === goalId);
    if (!goal) {
      throw new StoreError(
        `goal ${JSON.stringify(goalId)} was not found in session ${JSON.stringify(sessionId)}`,
      );
    }
    return goal;
  }

  // Check the final graph even for drafts. Only this batch may opt in to
  // dispatch. Other drafts, claimed tasks and completed receipts stay intact.
  syncGoalTasks(sessionId: string, changed: ReadonlySet<string>, syncTasks: boolean): SubGoal[] {
    return this.transaction(() => {
      const updated = this.listGoals(sessionId);
      const tasks = this.listTasks(sessionId);
      validateGoalDependencies(updated, tasks, changed, syncTasks);
      if (!syncTasks) return updated;
      const goals = updated.filter((goal) => changed.has(goal.id));
      const existingTasks = new Map(tasks.map((task) => [task.id, task]));
      const now = Date.now();
      for (const [index, goal] of goals.entries()) {
        const existing = existingTasks.get(goal.id);
        if (goal.status === "SUPERSEDED") {
          if (existing?.status === "IN_PROGRESS")
            throw new WorkflowConflictError("請等目前步驟結束後再取代目標。");
          if (existing && existing.status === "PENDING") {
            this.database
              .prepare(
                "UPDATE tasks SET status = 'BLOCKED', error = ?, updated_at = ? WHERE id = ?",
              )
              .run("goal superseded", now + index, goal.id);
          }
          continue;
        }
        if (goal.status === "VERIFIED") {
          continue;
        }
        const verification = goal.acceptanceCriteria.join("; ");
        if (!existing) {
          this.database
            .prepare(
              `INSERT INTO tasks (
                id, session_id, assigned_run_id, title, status,
                artifact_json, attempt, error, updated_at
              ) VALUES (?, ?, NULL, ?, 'PENDING', ?, 0, NULL, ?)`,
            )
            .run(
              goal.id,
              sessionId,
              goal.title,
              canonicalJson({ verification, goalId: goal.id, verifierAgent: goal.verifierAgent }),
              now + index,
            );
        } else if (existing.status === "PENDING") {
          this.database
            .prepare(
              `UPDATE tasks SET title = ?, artifact_json = json_set(artifact_json,
                 '$.verification', ?, '$.verifierAgent', ?), updated_at = ?
               WHERE id = ? AND session_id = ? AND status = 'PENDING'`,
            )
            .run(goal.title, verification, goal.verifierAgent, now + index, goal.id, sessionId);
        }
      }
      const link = this.database.prepare(
        "INSERT OR IGNORE INTO task_dependencies (task_id, depends_on) VALUES (?, ?)",
      );
      for (const goal of goals) {
        const existing = existingTasks.get(goal.id);
        if (existing && existing.status !== "PENDING") continue;
        if (goal.status === "VERIFIED" || goal.status === "SUPERSEDED") continue;
        for (const dep of goal.dependsOn) link.run(goal.id, dep);
      }
      return updated;
    });
  }

  upsertGoalOptionSet(optionSet: GoalOptionSet): GoalOptionSet {
    this.database
      .prepare(
        `INSERT INTO goal_option_sets (
          id, session_id, title, summary, proposed_by, groups_json,
          status, selected_options_json, custom_notes_json,
          auto_selected, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          summary = excluded.summary,
          groups_json = excluded.groups_json,
          status = excluded.status,
          selected_options_json = excluded.selected_options_json,
          custom_notes_json = excluded.custom_notes_json,
          auto_selected = excluded.auto_selected,
          resolved_at = excluded.resolved_at`,
      )
      .run(
        optionSet.id,
        optionSet.sessionId,
        optionSet.title,
        optionSet.summary,
        optionSet.proposedBy,
        canonicalJson(optionSet.groups),
        optionSet.status,
        optionSet.selectedOptions ? canonicalJson(optionSet.selectedOptions) : null,
        optionSet.customNotes ? canonicalJson(optionSet.customNotes) : null,
        optionSet.autoSelected ? 1 : 0,
        optionSet.createdAt,
        optionSet.resolvedAt,
      );
    return optionSet;
  }

  listGoalOptionSets(sessionId: string, onlyOpen = false): GoalOptionSet[] {
    const rows = this.database
      .prepare(
        `SELECT * FROM goal_option_sets
         WHERE session_id = ? ${onlyOpen ? "AND status = 'open'" : ""}
         ORDER BY created_at`,
      )
      .all(sessionId) as {
      id: string;
      session_id: string;
      title: string;
      summary: string;
      proposed_by: string;
      groups_json: string;
      status: string;
      selected_options_json: string | null;
      custom_notes_json: string | null;
      auto_selected: number;
      created_at: number;
      resolved_at: number | null;
    }[];
    return rows.map((row) =>
      goalOptionSetSchema.parse({
        id: row.id,
        sessionId: row.session_id,
        title: row.title,
        summary: row.summary,
        proposedBy: row.proposed_by,
        groups: JSON.parse(row.groups_json),
        status: row.status,
        selectedOptions: row.selected_options_json ? JSON.parse(row.selected_options_json) : null,
        customNotes: row.custom_notes_json ? JSON.parse(row.custom_notes_json) : null,
        autoSelected: row.auto_selected === 1,
        createdAt: row.created_at,
        resolvedAt: row.resolved_at,
      }),
    );
  }

  getGoalOptionSet(sessionId: string, optionSetId: string): GoalOptionSet {
    const found = this.listGoalOptionSets(sessionId).find((item) => item.id === optionSetId);
    if (!found) {
      throw new StoreError(
        `goal option set ${JSON.stringify(optionSetId)} was not found in session ${JSON.stringify(sessionId)}`,
      );
    }
    return found;
  }

  enqueuePrompt(
    sessionId: string,
    sourceClient: "OPEN_WEBUI" | "WEB" | "VSCODE" | "SYSTEM",
    content: string,
  ): QueuedPrompt {
    const id = randomUUID();
    const createdAt = Date.now();
    return this.transaction(() => {
      this.database
        .prepare(
          `INSERT INTO queued_prompts (
            id, session_id, source_client, content, status, created_at, dispatched_at
          ) VALUES (?, ?, ?, ?, 'queued', ?, NULL)`,
        )
        .run(id, sessionId, sourceClient, content, createdAt);
      this.appendEventLocked(
        sessionId,
        this.getOrchestratorRunId(sessionId),
        "PROMPT_QUEUED",
        { promptId: id, sourceClient, content },
        { sourceClient },
      );
      return queuedPromptSchema.parse({
        id,
        sessionId,
        sourceClient,
        content,
        status: "queued",
        createdAt,
        dispatchedAt: null,
      });
    });
  }

  listQueuedPrompts(sessionId: string, onlyQueued = true): QueuedPrompt[] {
    const rows = this.database
      .prepare(
        `SELECT * FROM queued_prompts
         WHERE session_id = ? ${onlyQueued ? "AND status = 'queued'" : ""}
         ORDER BY created_at, rowid`,
      )
      .all(sessionId) as {
      id: string;
      session_id: string;
      source_client: string;
      content: string;
      status: string;
      created_at: number;
      dispatched_at: number | null;
    }[];
    return rows.map((row) =>
      queuedPromptSchema.parse({
        id: row.id,
        sessionId: row.session_id,
        sourceClient: row.source_client,
        content: row.content,
        status: row.status,
        createdAt: row.created_at,
        dispatchedAt: row.dispatched_at,
      }),
    );
  }

  private dequeueLocked(sessionId: string): QueuedPrompt | null {
    const next = this.listQueuedPrompts(sessionId, true)[0];
    if (!next) {
      return null;
    }
    const dispatchedAt = Date.now();
    this.database
      .prepare("UPDATE queued_prompts SET status = 'dispatched', dispatched_at = ? WHERE id = ?")
      .run(dispatchedAt, next.id);
    this.appendEventLocked(
      sessionId,
      this.getOrchestratorRunId(sessionId),
      "PROMPT_DEQUEUED",
      { promptId: next.id, content: next.content },
      { sourceClient: next.sourceClient },
    );
    return {
      ...next,
      status: "dispatched",
      dispatchedAt,
    };
  }

  clearQueuedPrompts(sessionId: string): number {
    return this.transaction(() => {
      const result = this.database
        .prepare(
          "UPDATE queued_prompts SET status = 'cancelled', dispatched_at = ? WHERE session_id = ? AND status = 'queued'",
        )
        .run(Date.now(), sessionId);
      const cleared = Number(result.changes);
      if (cleared > 0) {
        this.appendEventLocked(sessionId, this.getOrchestratorRunId(sessionId), "PROMPT_DEQUEUED", {
          cleared,
          cancelled: true,
        });
      }
      return cleared;
    });
  }

  private appendFollowUpLocked(
    sessionId: string,
    title: string,
    verification = "Verify queued follow-up",
  ): string {
    const taskId = randomUUID();
    const now = Date.now();
    this.database
      .prepare(
        `INSERT INTO tasks (
            id, session_id, assigned_run_id, title, status,
            artifact_json, attempt, error, updated_at
          ) VALUES (?, ?, NULL, ?, 'PENDING', ?, 0, NULL, ?)`,
      )
      .run(taskId, sessionId, title, canonicalJson({ verification, queuedFollowUp: true }), now);
    this.appendEventLocked(sessionId, this.getOrchestratorRunId(sessionId), "TASK_UPDATED", {
      taskId,
      status: "PENDING",
      queuedFollowUp: true,
    });
    return taskId;
  }

  resetBlockedTasks(sessionId: string, taskId?: string): TaskRecord[] {
    return this.transaction(() => {
      const retired = new Set(
        this.listGoals(sessionId)
          .filter((g) => g.status === "SUPERSEDED")
          .map((g) => g.id),
      );
      const candidates = this.listTasks(sessionId).filter(
        (task) =>
          task.status === "BLOCKED" && !retired.has(task.id) && (!taskId || task.id === taskId),
      );
      const now = Date.now();
      for (const [index, task] of candidates.entries()) {
        this.database
          .prepare(
            `UPDATE tasks
             SET status = 'PENDING', assigned_run_id = NULL, lease_expires_at = NULL,
                 error = NULL, updated_at = ?
             WHERE id = ? AND session_id = ?`,
          )
          .run(now + index, task.id, sessionId);
        this.appendEventLocked(sessionId, this.getOrchestratorRunId(sessionId), "TASK_RETRIED", {
          taskId: task.id,
          title: task.title,
          previousError: task.error,
        });
      }
      return this.listTasks(sessionId).filter((t) => candidates.some((c) => c.id === t.id));
    });
  }

  private evolutionProposalFromRow(row: EvolutionProposalRow): EvolutionProposal {
    return evolutionProposalSchema.parse({
      id: row.id,
      sessionId: row.session_id,
      title: row.title,
      baselineManifest: JSON.parse(row.baseline_manifest_json),
      proposedManifest: JSON.parse(row.proposed_manifest_json),
      rationale: row.rationale,
      metrics: JSON.parse(row.metrics_json),
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }
}

export function canonicalJson(value: unknown): string {
  const result = JSON.stringify(sortValue(value));
  if (result === undefined) {
    throw new StoreError("event payload is not JSON serializable");
  }
  return result;
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortValue);
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, sortValue(child)]);
    return Object.fromEntries(entries);
  }
  return value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
