// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import {
  type TaskCenter,
  type TaskSubmission,
  taskSubmissionSchema,
  type WorkspaceTask,
} from "@scrapyard/protocol";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { WorkflowConflictError } from "../errors.js";
import type { Services } from "../services.js";
import { readyTaskSql, retiredGoalSql } from "../store/event-store.js";
import { ProjectStore } from "../store/projects.js";
import type { OpenAiCompatibilityGateway } from "./openai-gateway.js";
import { pendingApprovalCounts } from "./workspace-updates.js";

type Row = Pick<
  WorkspaceTask,
  "id" | "repoId" | "title" | "updatedAt" | "done" | "total" | "checkpoints"
> & {
  archived: number | null;
  projectName: string | null;
  workId: string | null;
  status: string;
  mode: string;
  outcome: string | null;
  submitted: number;
  blocked: string | null;
  active: string | null;
  next: string | null;
};

function classify(row: Row, decisions: number, services: Services): WorkspaceTask["state"] {
  if (decisions) return "WAITING_APPROVAL";
  if (row.status === "COMPLETED") return "COMPLETED";
  if (services.engine.isPlanning(row.id)) return "PLANNING";
  if (row.status === "FAILED" || row.outcome === "FAILED") return "FAILED";
  if (services.controls.isPaused(row.id)) return "PAUSED";
  if (row.outcome === "SESSION_CANCELLED") return "CANCELLED";
  if (row.outcome === "PLAN_REJECTED") return "REJECTED";
  if (row.blocked !== null || row.outcome === "ESCALATED") return "BLOCKED";
  if (row.active !== null) return "IN_PROGRESS";
  if (row.mode === "ACT" && row.total > 0 && row.done === row.total) return "STEPS_DONE";
  if (row.mode === "ACT" && !row.next && row.done < row.total) return "HELD";
  if (row.mode === "ACT") return "PENDING";
  if (row.outcome === "MODEL_REQUESTED" || (row.submitted && !row.outcome)) return "INTERRUPTED";
  return "IDLE";
}

const order: Record<WorkspaceTask["state"], number> = {
  WAITING_APPROVAL: 0,
  BLOCKED: 1,
  FAILED: 1,
  INTERRUPTED: 1,
  HELD: 2,
  PAUSED: 2,
  REJECTED: 2,
  IN_PROGRESS: 3,
  PLANNING: 3,
  PENDING: 2,
  IDLE: 5,
  COMPLETED: 6,
  STEPS_DONE: 4,
  CANCELLED: 6,
};

// One read projection for REST and IDE. No worktree walks, transcript bodies, logs or error details.
export function taskCenter(services: Services): TaskCenter {
  const db = services.store.database;
  const counts = pendingApprovalCounts(services);
  const rows = db
    .prepare(`WITH progress AS (
   SELECT session_id, count(*) AS total, sum(status='DONE') AS done,
     min(CASE WHEN status='IN_PROGRESS' THEN substr(title,1,140) END) AS active,
     min(CASE WHEN status='BLOCKED' THEN substr(title,1,140) END) AS blocked
   FROM tasks WHERE NOT ${retiredGoalSql("tasks")} GROUP BY session_id
 )
 SELECT (SELECT json_extract(payload_json,'$.archived') FROM events WHERE session_id=s.id AND event_type='SESSION_ORGANIZED' ORDER BY session_seq DESC LIMIT 1) archived, wp.name AS projectName, wi.id AS workId, s.id, s.repo_id AS repoId, s.status, s.workflow_mode AS mode, s.updated_at AS updatedAt,
   coalesce(p.total,0) AS total, coalesce(p.done,0) AS done, p.active, p.blocked,
   (SELECT substr(title,1,140) FROM tasks WHERE id=(${readyTaskSql("s.id")})) AS next,
   (SELECT count(*) FROM checkpoints WHERE session_id=s.id) AS checkpoints,
   (sub.request_id IS NOT NULL AND sub.digest NOT LIKE 'promote:%') AS submitted,
   (SELECT event_type FROM events WHERE session_id=s.id AND event_type IN
     ('PLAN_CREATED','PLAN_APPROVED','PLAN_REJECTED','MODEL_REQUESTED','TASK_RETRIED','TASK_CLAIMED',
      'SESSION_CANCELLED','FAILED','ESCALATED','COMPLETED') ORDER BY session_seq DESC LIMIT 1) AS outcome,
   coalesce((SELECT json_extract(payload_json,'$.title') FROM events WHERE session_id=s.id AND event_type='SESSION_ORGANIZED' ORDER BY session_seq DESC LIMIT 1),
   (SELECT substr(json_extract(payload_json,'$.objective'),1,160)
     FROM events WHERE session_id=s.id AND event_type IN ('MODEL_REQUESTED','PLAN_CREATED') ORDER BY session_seq DESC LIMIT 1),
     substr(json_extract(s.plan_json,'$.objective'),1,160),substr(wi.objective,1,160),s.repo_id) AS title
 FROM sessions s LEFT JOIN progress p ON p.session_id=s.id
 LEFT JOIN workspace_submissions sub ON sub.session_id=s.id
 LEFT JOIN work_members wm ON wm.request_id=sub.request_id
 LEFT JOIN work_items wi ON wi.id=wm.item_id
 LEFT JOIN work_projects wp ON wp.id=wi.project_id
 WHERE s.execution_mode <> 'CHAT_ONLY'`)
    .all() as Row[];
  const tasks = rows.map((row): WorkspaceTask => {
    const { id, repoId, title, updatedAt, total, done, checkpoints } = row;
    const decisions = (counts.get(id) ?? 0) + Number(row.status === "WAITING_APPROVAL");
    const state = classify(row, decisions, services);
    return {
      id,
      repoId,
      ...(row.archived ? { archived: true } : {}),
      ...(row.workId && row.projectName
        ? { workId: row.workId, projectName: row.projectName }
        : {}),
      title,
      updatedAt,
      total,
      done,
      checkpoints,
      decisions,
      state,
      attention: order[state] < 3,
      step: row.blocked ?? row.active ?? row.next,
    };
  });
  tasks.sort(
    (a, b) =>
      order[a.state] - order[b.state] || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
  );
  return {
    tasks,
    groups: new ProjectStore(db).list(),
    ...(services.improvement ? { improvement: services.improvement.snapshot() } : {}),
  };
}

export function registerTaskCenter(
  instance: FastifyInstance,
  services: Services,
  gateway: OpenAiCompatibilityGateway,
  capacity: number,
  validateBase: (input: TaskSubmission) => Promise<void>,
) {
  const path = "/v1/workspace/tasks";
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const reservations = new Map<string, { digest: string; result: Promise<{ id: string }> }>();
  const running = new Set<Promise<void>>();
  app.get(path, async (_req, reply) => {
    reply.header("cache-control", "private, no-store");
    return taskCenter(services);
  });
  async function start(input: TaskSubmission, digest: string) {
    await validateBase(input);
    const { id } = await services.engine.createSession(input.repoId, undefined, input.sha, {
      requestId: input.requestId,
      digest,
    });
    // The gateway records both turns, including failures. The user text is always a plan argument.
    const job = gateway
      .sessionChat(id, "/plan " + input.objective, "WEB", input.requestId)
      .then(
        () => {},
        () => {
          app.log.warn({ sessionId: id }, "Background planning failed");
        },
      )
      .finally(() => running.delete(job));
    running.add(job);
    return { id };
  }
  app.post(path, { schema: { body: taskSubmissionSchema } }, async (req, reply) => {
    reply.code(202);
    return submit(req.body);
  });
  async function submit(input: TaskSubmission): Promise<{ id: string }> {
    const { requestId, repoId, base, sha, objective } = input;
    const identity = [repoId, base, sha, objective];
    if (input.template) identity.push(input.template.id, String(input.template.version));
    const digest = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
    const previous = services.store.database
      .prepare("SELECT session_id AS id,digest FROM workspace_submissions WHERE request_id=?")
      .get(requestId);
    const pending = reservations.get(requestId);
    if ((previous && previous.digest !== digest) || (pending && pending.digest !== digest))
      throw new WorkflowConflictError("同一個送出識別碼不可更換目標或版本。");

    if (previous) return { id: String(previous.id) };
    if (pending) return pending.result;
    if (reservations.size + running.size >= capacity)
      throw new WorkflowConflictError("規劃工作已滿，請稍後重試。");
    const result = start(input, digest);
    reservations.set(requestId, { digest, result });
    try {
      return await result;
    } finally {
      reservations.delete(requestId);
    }
  }
  app.addHook("onClose", async () => {
    await Promise.allSettled(running);
  });
  return submit;
}
