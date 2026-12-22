// SPDX-License-Identifier: Apache-2.0
import { type ThinkingLevel, thinkingLevelSchema } from "@scrapyard/protocol";
import type { EventStore } from "../store/event-store.js";

export type Thinking = { level: ThinkingLevel; boostChars: number };
export const answerNow: Thinking = { level: "off", boostChars: 0 };
const chars = { off: 0, low: 2000, medium: 8000, high: 16000, max: 32000 };
const reserve = { off: 0, low: 128, medium: 256, high: 1024, max: 2048 };

// Recover only the durable policy, never private steering notes or transient controls.
export function readThinking(store: EventStore, sessionId: string) {
  const row = store.database
    .prepare(`SELECT
    coalesce(json_extract(payload_json,'$.level'),json_extract(payload_json,'$.thinkingLevel')) level,
    json_extract(payload_json,'$.boostChars') boost,
    coalesce(json_extract(payload_json,'$.ultracode'),json_extract(payload_json,'$.enabled')) ultra
    FROM events WHERE session_id=? AND event_type IN ('THINKING_UPDATED','ULTRACODE_ENABLED')
    ORDER BY session_seq DESC LIMIT 1`)
    .get(sessionId);
  const level = thinkingLevelSchema.parse(row?.level ?? "medium");
  const ultracode = row?.ultra === 1;
  const boostChars = level === "off" ? 0 : Number(row?.boost ?? (ultracode ? 16000 : 0));
  if (!Number.isInteger(boostChars) || boostChars < 0 || boostChars > 64000)
    throw Error("Invalid stored thinking budget");
  return { level, boostChars, ultracode };
}

export function watchdogLimit(thinking: Thinking, maxChars: number) {
  return thinking.level === "off"
    ? 0
    : Math.min(maxChars, chars[thinking.level] + thinking.boostChars);
}

export function thinkingFields(thinking: Thinking | undefined, llama: boolean) {
  if (!thinking) return {};
  const { level } = thinking;
  return {
    reasoning_effort: level === "off" ? "none" : level === "max" ? "high" : level,
    ...(llama
      ? {
          chat_template_kwargs: { enable_thinking: level !== "off" },
          ...(level === "off" ? { reasoning_budget_tokens: 0 } : {}),
        }
      : {}),
  };
}

// A shared completion cap cannot force providers to split hidden and visible
// tokens. Keep room for an answer. Only numeric provider feedback can enlarge
// the estimate, and only inside this run at the same effort and boost.
export function thinkingDemand(start: number, thinking?: Thinking, observed = 0) {
  if (!thinking || thinking.level === "off") return { target: start, reasoning: 0 };
  const baseline = reserve[thinking.level];
  const reasoning = reasoningReserve(thinking, observed);
  const visible = start - (baseline <= 256 ? baseline : 0);
  return { target: visible + reasoning, reasoning };
}
// Bound feedback relative to the user's setting. One outlier must never
// compound across steps or borrow the remaining window from the next answer.
export function reasoningReserve(thinking: Thinking, observed = 0) {
  if (thinking.level === "off") return 0;
  const base = reserve[thinking.level] + Math.ceil((thinking.boostChars / 8000) * 512);
  return Math.min(Math.ceil(base * 1.25), Math.max(base, observed));
}
export function reasoningShare(total: number, requested: number) {
  return Math.min(requested, Math.max(0, total - Math.min(256, Math.ceil(total / 2))));
}
