// SPDX-License-Identifier: Apache-2.0
import {
  type ContextReport,
  contextReportSchema,
  type OutputReport,
  outputReportSchema,
} from "@scrapyard/protocol";
import type { EventStore } from "../store/event-store.js";
import { inheritedMemory } from "./chat-memory.js";
import { memoryCards } from "./memory-map.js";

export function reviewUsage(store: EventStore, sessionId: string) {
  const row = store.database
    .prepare(`WITH ranked AS (
   SELECT payload_json,seq,row_number() over(partition by agent_run_id order by seq desc) as pos
   FROM events WHERE session_id=? AND event_type='CONTEXT_SUMMARY_STATUS')
   SELECT (select json_extract(payload_json,'$.state') from ranked order by seq desc limit 1) state,
   SUM(json_extract(payload_json,'$.calls')) calls, SUM(json_extract(payload_json,'$.chargedTokens')) chargedTokens,
   SUM(json_extract(payload_json,'$.promptTokens')) promptTokens,SUM(json_extract(payload_json,'$.completionTokens')) completionTokens,
   SUM(json_extract(payload_json,'$.used')) used FROM ranked WHERE pos=1`)
    .get(sessionId);
  return row?.state ? row : undefined;
}
// Both transports expose only the numeric plan and safe rejection fields.
// A promised retry can be cancelled. Count only the next plan for this run.
export function outputReport(store: EventStore, sessionId: string): OutputReport {
  const plan = store.database
    .prepare(
      "SELECT payload_json FROM events WHERE session_id=? AND event_type='CONTEXT_USAGE_PLANNED' ORDER BY session_seq DESC LIMIT 1",
    )
    .get(sessionId);
  const row = store.database
    .prepare(`SELECT session_seq,agent_run_id,payload_json,
    count(*) FILTER (WHERE json_extract(payload_json,'$.kind')='output-limit') OVER () cuts,
    count(*) FILTER (WHERE json_extract(payload_json,'$.kind')='stream-incomplete') OVER () interruptions
    FROM events WHERE session_id=? AND event_type='MODEL_RESPONSE_REJECTED'
    AND json_extract(payload_json,'$.kind') IN ('output-limit','stream-incomplete')
    ORDER BY session_seq DESC LIMIT 1`)
    .get(sessionId);
  if (!plan && !row) return {};
  const base = {
    ...(plan ? { plan: JSON.parse(String(plan.payload_json)) } : {}),
    truncations: Number(row?.cuts ?? 0),
    streamInterruptions: Number(row?.interruptions ?? 0),
  };
  if (!row) return outputReportSchema.parse(base);
  const { kind, attempt, limit, outputTokens, nextOutputTokens, action } = JSON.parse(
    String(row.payload_json),
  );
  const retry =
    nextOutputTokens &&
    store.database
      .prepare(`SELECT
    json_extract(payload_json,'$.attempt') attempt, json_extract(payload_json,'$.outputTokens') tokens
    FROM events WHERE session_id=? AND agent_run_id IS ? AND session_seq>?
    AND event_type='CONTEXT_USAGE_PLANNED' ORDER BY session_seq LIMIT 1`)
      .get(sessionId, row.agent_run_id ?? null, Number(row.session_seq));
  return outputReportSchema.parse({
    ...base,
    latestRejection: {
      kind,
      attempt,
      limit,
      outputTokens,
      nextOutputTokens,
      ...(action ? { action } : {}),
    },
    retryStarted: retry?.attempt === attempt + 1 && retry.tokens > 0,
  });
}

export function contextReport(
  store: EventStore,
  sessionId: string,
  available = false,
): ContextReport {
  const conversation = store.getConversation(sessionId);
  const policy = store.contextPolicy(sessionId);
  const review = reviewUsage(store, sessionId);
  const sample = store.database
    .prepare(`SELECT json_extract(payload_json,'$.contextMeter') meter FROM events
    WHERE session_id=? AND event_type='LEASE_RENEWED' AND json_type(payload_json,'$.contextMeter')='object'
    ORDER BY session_seq DESC LIMIT 1`)
    .get(sessionId);
  const cache = store.database
    .prepare(`SELECT COUNT(*) samples,
 SUM(json_extract(payload_json,'$.contextMeter.actual')) input,SUM(json_extract(payload_json,'$.contextMeter.cached')) cached
 FROM events WHERE session_id=? AND event_type='LEASE_RENEWED' AND json_type(payload_json,'$.contextMeter.cached')='integer' AND json_extract(payload_json,'$.contextMeter.actual')>0`)
    .get(sessionId);
  const pendingRequest = store.pendingCompact(sessionId);
  const branch =
    policy.inherit && conversation.branchFrom ? inheritedMemory(store, sessionId) : undefined;
  const totals = store.database
    .prepare(`WITH projections AS (
    SELECT json_extract(payload_json,'$.mode') kind, json_type(payload_json,'$.round') round,
    json_type(payload_json,'$.measure') measured FROM events
    WHERE session_id=? AND event_type='CONTEXT_PROJECTED')
    SELECT count(*) FILTER(WHERE kind='mid-loop') auto,
    count(*) FILTER(WHERE kind='manual' AND measured='object') manual,
    count(*) FILTER(WHERE kind='overflow') overflow,
    count(*) FILTER(WHERE kind='repair' OR (kind IS NULL AND round IS NOT NULL)) repair FROM projections`)
    .get(sessionId);
  const latest = store.database
    .prepare(`SELECT json_extract(payload_json,'$.measure') value FROM events
    WHERE session_id=? AND event_type='CONTEXT_PROJECTED' AND json_type(payload_json,'$.measure')='object'
    ORDER BY session_seq DESC LIMIT 1`)
    .get(sessionId);
  const outcome = store.database
    .prepare(`SELECT event_type,json_extract(payload_json,'$.reason') reason FROM events
    WHERE session_id=? AND (event_type='CONTEXT_COMPACT_SKIPPED' OR (event_type='CONTEXT_PROJECTED' AND json_type(payload_json,'$.measure')='object'))
    ORDER BY session_seq DESC LIMIT 1`)
    .get(sessionId);
  const cards = policy.recall ? memoryCards(store, sessionId, undefined, policy.pins) : undefined;
  return contextReportSchema.parse({
    ...(cards ? { memory: cards } : {}),
    ...outputReport(store, sessionId),
    sessionId,
    ...(cache?.samples ? { cache } : {}),
    ...(sample ? { meter: JSON.parse(String(sample.meter)) } : {}),
    reviewAvailable: available && conversation.executionMode !== "CHAT_ONLY",
    ...(review ? { review } : {}),
    ...(branch ? { branch } : {}),
    totals,
    ...(outcome?.event_type === "CONTEXT_COMPACT_SKIPPED" ? { skipped: outcome.reason } : {}),
    pending: pendingRequest !== undefined,
    policy,
    ...(pendingRequest !== undefined ? { pendingRequest } : {}),
    ...(latest ? { latest: JSON.parse(String(latest.value)) } : {}),
  });
}
