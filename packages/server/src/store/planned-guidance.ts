// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from "node:sqlite";
import { type PlannedNote, plannedNoteSchema, type WorkflowRequest } from "@scrapyard/protocol";
import { WorkflowConflictError } from "../errors.js";

export function plannedInbox(db: DatabaseSync, sessionId: string) {
  const planSeq = Number(
    db
      .prepare("SELECT MAX(seq) n FROM events WHERE session_id=? AND event_type='PLAN_CREATED'")
      .get(sessionId)?.n ?? 0,
  );
  const rows = db
    .prepare(
      "SELECT seq,event_type,payload_json,created_at,agent_run_id FROM events WHERE session_id=? AND seq>? AND event_type IN ('WORKFLOW_NOTE','WORKFLOW_RECEIPT','WORKFLOW_GATE') ORDER BY seq",
    )
    .all(sessionId, planSeq);
  const gates = new Map<string, { held: boolean; version: number }>();
  const notes = new Map<string, PlannedNote>();
  for (const row of rows) {
    const p = JSON.parse(String(row.payload_json));
    if (row.event_type === "WORKFLOW_GATE") {
      gates.set(p.taskId, { held: p.held, version: Number(row.seq) });
    } else if (row.event_type === "WORKFLOW_NOTE") {
      const note = plannedNoteSchema.parse({ ...p, version: Number(row.seq), receipts: [] });
      notes.set(note.id, note);
    } else
      for (const id of p.ids) {
        const note = notes.get(id);
        if (note && note.taskId === p.taskId && !note.withdrawn)
          note.receipts.push({
            role: p.role,
            attempt: p.attempt,
            runId: String(row.agent_run_id),
            at: Number(row.created_at),
          });
      }
  }
  return { planSeq, gates, notes: [...notes.values()] };
}

type Change = Exclude<WorkflowRequest, { action: "read" | "gate" }>;
export function prepareChange(
  db: DatabaseSync,
  input: Change,
  author: PlannedNote["author"],
  sourceTask?: string,
) {
  const { sessionId, taskId, id } = input;
  const { planSeq, notes } = plannedInbox(db, sessionId);
  const current = notes.find((note) => note.id === id);
  const conflict = () => new WorkflowConflictError("流程或指引已變更，請重新整理。");
  if (planSeq !== input.planSeq) throw conflict();
  if (input.action === "add" && current) {
    if (
      current.taskId === taskId &&
      current.retryFor === input.retryFor &&
      current.text === input.text &&
      current.audience === input.audience &&
      current.author === author &&
      !current.withdrawn
    )
      return null;
    throw conflict();
  }
  const retryFor = input.action === "add" ? input.retryFor : current?.retryFor;
  const eligible = db
    .prepare(
      "SELECT 1 FROM tasks t JOIN sessions s ON s.id=t.session_id WHERE t.id=? AND t.session_id=? AND (t.status='PENDING' OR (t.status='BLOCKED' AND t.attempt>0)) AND t.attempt=? AND s.status IN ('RUNNING','WAITING_APPROVAL')",
    )
    .get(taskId, sessionId, (retryFor ?? 1) - 1);
  if (!eligible) throw conflict();
  if (input.action !== "add") {
    if (
      !current ||
      current.taskId !== taskId ||
      current.withdrawn ||
      current.version !== input.version
    )
      throw conflict();
    if (input.action === "withdraw")
      return {
        id,
        taskId,
        author: current.author,
        text: current.text,
        audience: current.audience,
        ...(retryFor ? { retryFor } : {}),
        withdrawn: true,
        ...(current.sourceTask ? { sourceTask: current.sourceTask } : {}),
      };
    if (current.author !== "WEB" && current.author !== "VSCODE") throw conflict();
  }
  const others = notes.filter(
    (n) =>
      n.taskId === taskId &&
      n.id !== id &&
      !n.withdrawn &&
      (!n.retryFor || n.retryFor === retryFor),
  );
  if (
    others.length >= 16 ||
    others.reduce((sum, n) => sum + n.text.length, input.text.length) > 4000
  )
    throw new WorkflowConflictError("每個節點最多 16 筆、合計 4000 字。");
  return {
    id,
    taskId,
    author,
    text: input.text,
    audience: input.audience,
    ...(retryFor ? { retryFor } : {}),
    withdrawn: false,
    ...(sourceTask ? { sourceTask } : {}),
  };
}
