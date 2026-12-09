import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  type AgentRole,
  type AgentRunRecord,
  agentRunSchema,
  type CheckpointRecord,
  checkpointSchema,
  type EventRecord,
  type EventType,
  eventSchema,
  HARNESS_VERSION,
  type PlanSpec,
  planSpecSchema,
  type Session,
  type SessionStatus,
  sessionSchema,
  type TaskRecord,
  type TaskStatus,
  taskSchema,
  type WorkflowMode,
} from "@scrapyard/protocol";
import { StaleSessionError, StoreError } from "../errors.js";
import { SCHEMA_SQL, SCHEMA_VERSION } from "./schema.js";

type SessionUpdate = {
  workflowMode?: WorkflowMode;
  status?: SessionStatus;
  plan?: PlanSpec;
  lastError?: string | null;
};

type EventOptions = {
  sourceClient?: "OPEN_WEBUI" | "VSCODE" | "SYSTEM";
  checkpointSha?: string;
  update?: SessionUpdate;
  expectedVersion?: number;
};

type CreateSessionInput = {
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
};

type SessionRow = {
  id: string;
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

export class EventStore {
  readonly database: DatabaseSync;

  constructor(databasePath: string) {
    mkdirSync(path.dirname(databasePath), { recursive: true });
    this.database = new DatabaseSync(databasePath, { timeout: 5_000 });
  }

  initialize(): void {
    this.database.exec("PRAGMA journal_mode = WAL");
    this.database.exec("PRAGMA foreign_keys = ON");
    this.database.exec("PRAGMA busy_timeout = 5000");
    this.database.exec(SCHEMA_SQL);
    this.database
      .prepare("INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?, ?)")
      .run(SCHEMA_VERSION, Date.now());
  }

  close(): void {
    this.database.close();
  }

  createSession(input: CreateSessionInput): { session: Session; event: EventRecord } {
    return this.transaction(() => {
      const runId = randomUUID();
      const now = Date.now();
      try {
        this.database
          .prepare(
            `INSERT INTO sessions (
              id, external_chat_id, repo_id, repo_path, worktree_path,
              execution_mode, workflow_mode, harness_version, status,
              version, plan_json, last_error, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 'REMOTE_REPO', 'PLAN', ?, 'RUNNING',
              0, NULL, NULL, ?, ?)`,
          )
          .run(
            input.id,
            input.externalChatId ?? null,
            input.repoId,
            input.repoPath,
            input.worktreePath,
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
          .run(runId, input.id, input.worktreePath, now);
        const event = this.appendEventLocked(input.id, runId, "SESSION_CREATED", {
          repoId: input.repoId,
          worktreePath: input.worktreePath,
          workflowMode: "PLAN",
        });
        return { session: this.getSession(input.id), event };
      } catch (error) {
        throw new StoreError(`could not create session: ${errorMessage(error)}`);
      }
    });
  }

  getSession(sessionId: string): Session {
    const row = this.database.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId) as
      | SessionRow
      | undefined;
    if (!row) {
      throw new StoreError(`session ${JSON.stringify(sessionId)} was not found`);
    }
    return sessionSchema.parse({
      id: row.id,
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

  listSessions(): Session[] {
    const rows = this.database
      .prepare("SELECT * FROM sessions ORDER BY created_at DESC")
      .all() as SessionRow[];
    return rows.map((row) => this.sessionFromRow(row));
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

  recordPlan(sessionId: string, agentRunId: string, plan: PlanSpec): EventRecord {
    return this.transaction(() => {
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
      for (const task of plan.tasks) {
        statement.run(
          task.id,
          sessionId,
          task.title,
          canonicalJson({ verification: task.verification }),
          now,
        );
      }
      return event;
    });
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
    this.database
      .prepare(
        `INSERT INTO agent_runs (
          id, session_id, parent_run_id, role, worktree_path, model_id,
          prompt_tokens, cached_tokens, completion_tokens, wall_time_ms,
          status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 'running', ?)`,
      )
      .run(
        runId,
        input.sessionId,
        input.parentRunId ?? null,
        input.role,
        input.worktreePath ?? null,
        input.modelId,
        Date.now(),
      );
    return runId;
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
         SET status = ?, wall_time_ms = ?, prompt_tokens = ?,
           cached_tokens = ?, completion_tokens = ?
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

  listTasks(sessionId: string): TaskRecord[] {
    const rows = this.database
      .prepare("SELECT * FROM tasks WHERE session_id = ? ORDER BY updated_at, id")
      .all(sessionId) as TaskRow[];
    return rows.map((row) =>
      taskSchema.parse({
        id: row.id,
        sessionId: row.session_id,
        assignedRunId: row.assigned_run_id,
        title: row.title,
        status: row.status,
        artifact: row.artifact_json ? JSON.parse(row.artifact_json) : null,
        attempt: row.attempt,
        error: row.error,
        updatedAt: row.updated_at,
      }),
    );
  }

  updateTask(
    taskId: string,
    sessionId: string,
    status: TaskStatus,
    agentRunId: string,
    options: { artifact?: Record<string, unknown>; error?: string } = {},
  ): EventRecord {
    return this.transaction(() => {
      const update = this.database
        .prepare(
          `UPDATE tasks
           SET status = ?, assigned_run_id = ?, artifact_json = ?,
             attempt = attempt + 1, error = ?, updated_at = ?
           WHERE id = ? AND session_id = ?`,
        )
        .run(
          status,
          agentRunId,
          options.artifact ? canonicalJson(options.artifact) : null,
          options.error ?? null,
          Date.now(),
          taskId,
          sessionId,
        );
      if (update.changes !== 1) {
        throw new StoreError(
          `task ${JSON.stringify(taskId)} does not belong to session ${JSON.stringify(sessionId)}`,
        );
      }
      return this.appendEventLocked(sessionId, agentRunId, "TASK_UPDATED", {
        taskId,
        status,
        ...(options.error ? { error: options.error } : {}),
      });
    });
  }

  getOrchestratorRunId(sessionId: string): string {
    const row = this.database
      .prepare(
        `SELECT id FROM agent_runs
         WHERE session_id = ? AND role = 'orchestrator'
         ORDER BY created_at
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
      .prepare("SELECT * FROM agent_runs WHERE session_id = ? ORDER BY created_at")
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
        createdAt: row.created_at,
      }),
    );
  }

  private appendEventLocked(
    sessionId: string,
    agentRunId: string,
    eventType: EventType,
    payload: Record<string, unknown>,
    options: EventOptions = {},
  ): EventRecord {
    const session = this.getSession(sessionId);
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

    return eventSchema.parse({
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
  }

  private transaction<T>(operation: () => T): T {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  private sessionFromRow(row: SessionRow): Session {
    return sessionSchema.parse({
      id: row.id,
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
