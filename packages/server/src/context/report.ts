// SPDX-License-Identifier: Apache-2.0
import { type ContextReport, contextReportSchema } from "@scrapyard/protocol";
import type { EventStore } from "../store/event-store.js";
import { inheritedMemory } from "./chat-memory.js";

export function contextReport(store: EventStore, sessionId: string): ContextReport {
  const conversation = store.getConversation(sessionId);
  const policy = store.contextPolicy(sessionId);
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
  return contextReportSchema.parse({
    sessionId,
    ...(branch ? { branch } : {}),
    totals,
    ...(outcome?.event_type === "CONTEXT_COMPACT_SKIPPED" ? { skipped: outcome.reason } : {}),
    pending: pendingRequest !== undefined,
    policy,
    ...(pendingRequest !== undefined ? { pendingRequest } : {}),
    ...(latest ? { latest: JSON.parse(String(latest.value)) } : {}),
  });
}
