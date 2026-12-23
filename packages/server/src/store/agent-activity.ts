// SPDX-License-Identifier: Apache-2.0
import {
  type AgentActivity,
  type AgentRunRecord,
  activityLimits,
  activityToolSchema,
  agentActivitySchema,
  type RunActivity,
  type RunActivityEvent,
} from "@scrapyard/protocol";
import { type EventStore, steeringReceipt } from "./event-store.js";

const focusLabels = [
  ["entry points and public API", "api"],
  ["dependencies and data flow", "data"],
  ["tests and deterministic verification", "tests"],
  ["safety, scope, and regression risk", "safety"],
] as const;
function toolName(value: unknown) {
  return activityToolSchema.safeParse(value).data ?? "other";
}
type Payload = Record<string, unknown>;
type Row = {
  id: string;
  seq: number;
  at: number;
  event_type: string;
  payload_json: string;
  anchor: number | null;
  run_count: number;
  event_count: number;
};
function eventFor(row: Row, payload: Payload, actor: AgentRunRecord): RunActivityEvent | undefined {
  const base = { seq: row.seq, at: row.at };
  switch (row.event_type) {
    case "SUBAGENT_DISPATCHED":
      return { ...base, kind: "dispatched" };
    case "SUBAGENT_RESULT": {
      if (payload.role !== actor.role || typeof payload.ok !== "boolean") return;
      if (!payload.ok || payload.staleGoal === true) return { ...base, kind: "rejected" };
      const reviewed =
        (actor.role === "verifier" && typeof payload.reason === "string") ||
        (actor.role === "coder" && typeof payload.verification === "string");
      return { ...base, kind: reviewed ? "reviewed" : "completed" };
    }
    case "PLUGIN_TOOL_REQUESTED": {
      if (!Array.isArray(payload.calls) || !payload.calls.length) return;
      const calls = payload.calls
        .slice(0, activityLimits.batch)
        .map((c) => ({ tool: toolName(c?.tool), revoked: c?.revoked === true }));
      return { ...base, kind: "requested", calls, count: payload.calls.length };
    }
    case "PLUGIN_TOOL_STARTED":
      return { ...base, kind: "started", tool: toolName(payload.tool) };
    case "PLUGIN_TOOL_SUCCEEDED":
      return { ...base, kind: "succeeded", tool: toolName(payload.tool) };
    case "KERNEL_FAILURE":
      if (payload.kind === "repeat-blocked")
        return { ...base, kind: "blocked", tool: toolName(payload.tool) };
      if (payload.kind === "tool-error")
        return { ...base, kind: "failed", tool: toolName(payload.tool) };
      return { ...base, kind: "interrupted" };
    case "WORKFLOW_RECEIPT":
      if (Array.isArray(payload.ids) && payload.ids.length)
        return { ...base, kind: "guidance", count: payload.ids.length };
      return;
    case "AGENT_RECOVERED":
      return { ...base, kind: "recovered" };
    case "CHECKPOINT_CREATED":
      return { ...base, kind: "checkpoint" };
    case "REPAIR_ATTEMPTED":
      return { ...base, kind: "retry" };
    case "MODEL_RESPONSE_REJECTED":
      return { ...base, kind: payload.kind === "output-limit" ? "truncated" : "interrupted" };
  }
}

// Read from the same immutable sequence used for chat. Keep the original dispatch
// and most recent evidence per agent. Never join on role, position or display name.
export function agentActivity(
  store: EventStore,
  sessionId: string,
  runs: AgentRunRecord[],
  tasks: ReadonlySet<string>,
): AgentActivity | undefined {
  const actors = new Map(
    runs
      .filter((r) => r.sessionId === sessionId && r.role !== "orchestrator")
      .map((r) => [r.id, r]),
  );
  if (!actors.size) return;
  const rows = store.database
    .prepare(`
 WITH dispatched AS (
   SELECT e.agent_run_id id, MIN(e.seq) origin, COUNT(*) OVER() run_count
   FROM events e JOIN agent_runs r ON e.agent_run_id=r.id AND e.session_id=r.session_id
   WHERE e.session_id=? AND e.event_type='SUBAGENT_DISPATCHED' AND r.role!='orchestrator'
   GROUP BY e.agent_run_id ORDER BY r.status='running' DESC, origin DESC LIMIT ?
 ), ranked AS (
   SELECT d.id,d.origin,d.run_count,e.seq,
    ROW_NUMBER() OVER(PARTITION BY d.id ORDER BY e.seq=d.origin DESC, e.seq DESC) pos,
    COUNT(*) OVER(PARTITION BY d.id) event_count
   FROM events e JOIN dispatched d ON e.agent_run_id=d.id
   WHERE e.session_id=? AND e.seq>=d.origin AND
   (e.seq=d.origin OR e.event_type IN ('SUBAGENT_RESULT','PLUGIN_TOOL_REQUESTED','PLUGIN_TOOL_STARTED',
    'PLUGIN_TOOL_SUCCEEDED','KERNEL_FAILURE','WORKFLOW_RECEIPT','AGENT_RECOVERED','CHECKPOINT_CREATED',
    'REPAIR_ATTEMPTED','MODEL_RESPONSE_REJECTED'))
 )
 SELECT q.id,q.seq,q.run_count,q.event_count,e.created_at at,e.event_type,e.payload_json,
 CASE WHEN q.seq=q.origin THEN
 (SELECT seq FROM events WHERE session_id=e.session_id AND seq<q.origin AND event_type='SESSION_CHAT'
   AND (json_extract(payload_json,'$.role') != 'assistant' OR
     (COALESCE(json_extract(payload_json,'$.presentation'),'chat') != 'activity' AND json_extract(payload_json,'$.content') != ?))
   ORDER BY seq DESC LIMIT 1) END anchor
 FROM ranked q JOIN events e ON e.seq=q.seq WHERE q.pos<=? ORDER BY q.seq
 `)
    .all(
      sessionId,
      activityLimits.runs,
      sessionId,
      steeringReceipt(sessionId),
      activityLimits.events,
    ) as Row[];
  if (!rows.length) return;
  const visible = new Map<string, RunActivity>();
  const returned = new Set<string>();
  for (const row of rows) {
    const actor = actors.get(row.id);
    if (!actor) continue;
    const payload = JSON.parse(row.payload_json) as Payload;
    const event = eventFor(row, payload, actor);
    if (event?.kind === "dispatched") {
      const run: RunActivity = {
        id: actor.id,
        anchor: row.anchor,
        omitted: row.event_count,
        events: [],
      };
      if (typeof payload.taskId === "string" && tasks.has(payload.taskId))
        run.taskId = payload.taskId;
      if (
        typeof payload.attempt === "number" &&
        Number.isSafeInteger(payload.attempt) &&
        payload.attempt > 0
      )
        run.attempt = payload.attempt;
      if (actor.role === "explorer")
        run.focus = focusLabels.find(
          ([label], i) => payload.focus === label + ", lane=" + (i + 1),
        )?.[1];
      if (actor.role === "coder" && run.taskId && Array.isArray(payload.explorerRunIds)) {
        const sources = Array.from(new Set<string>(payload.explorerRunIds))
          .filter(
            (id) =>
              returned.has(id) &&
              visible.get(id)?.taskId === run.taskId &&
              actor.parentRunId !== null &&
              actor.parentRunId === actors.get(id)?.parentRunId,
          )
          .slice(0, activityLimits.batch);
        if (sources.length) event.sources = sources;
      }
      visible.set(actor.id, run);
    }
    const run = visible.get(actor.id);
    if (!event || !run) continue;
    if (actor.role === "explorer" && event.kind === "completed") returned.add(actor.id);
    run.events.push(event);
    run.omitted--;
  }
  return agentActivitySchema.parse({
    omitted: rows[0]!.run_count - visible.size,
    runs: [...visible.values()],
  });
}
