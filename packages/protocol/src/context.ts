// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { thinkingLevelSchema } from "./tools/controls.js";

const count = z.number().int().nonnegative();
export const contextMeasureSchema = z.strictObject({
  mode: z.enum(["auto", "manual", "overflow"]),
  beforeTokens: count,
  afterTokens: count,
  windowTokens: count.positive(),
  reserveTokens: count,
  kept: count,
  compacted: count,
  evidence: count,
  unavailable: count,
  createdAt: count,
});
export type ContextMeasure = z.infer<typeof contextMeasureSchema>;
export const branchMemorySchema = z.strictObject({
  inherited: count,
  notes: z
    .array(
      z.strictObject({
        kind: z.enum(["request", "decision", "fact"]),
        role: z.enum(["user", "assistant"]),
        sourceSessionId: z.string().uuid(),
        seq: count.positive(),
        text: z.string().min(1).max(200),
      }),
    )
    .min(1)
    .max(12),
});
export type BranchMemory = z.infer<typeof branchMemorySchema>;
export const memoryCardSchema = z.strictObject({
  group: count.positive(),
  question: count.positive(),
  answer: count.positive(),
  title: z.string().max(136),
  brief: z.string().max(240),
});
export type MemoryCard = z.infer<typeof memoryCardSchema>;
const strategySchema = z.enum(["sliding", "brief", "batch", "adaptive"]);
export const contextPolicySchema = z.strictObject({
  version: count,
  profile: z.enum(["balanced", "compact", "preserve"]),
  inherit: z.boolean(),
  strategy: strategySchema.optional(),
  minimal: z.boolean().optional(),
  editor: z.enum(["auto", "unified", "search-replace", "whole-file"]).optional(),
  recall: z.boolean().optional(),
  pins: z
    .array(count.positive())
    .max(4)
    .refine((a) => new Set(a).size === a.length)
    .optional(),
  review: z.boolean().optional(),
});
export type ContextPolicy = z.infer<typeof contextPolicySchema>;
export const contextChangeSchema = z.discriminatedUnion("action", [
  contextPolicySchema.extend({ action: z.literal("set") }),
  z.strictObject({ action: z.literal("reset"), version: count }),
  z.strictObject({ action: z.literal("cancel"), requestSeq: count.positive() }),
]);
export type ContextChange = z.infer<typeof contextChangeSchema>;
export const contextReviewSchema = z.strictObject({
  state: z.enum([
    "disabled",
    "idle",
    "selecting",
    "reviewing",
    "accepted",
    "rewritten",
    "rejected",
    "invalid",
    "failed",
    "timeout",
    "cancelled",
    "stale",
    "expired",
    "limit",
  ]),
  calls: count,
  promptTokens: count,
  completionTokens: count,
  chargedTokens: count,
  used: count,
});
export const contextMeterSchema = z.strictObject({
  source: z.enum(["estimate", "llama-cpp", "fallback"]),
  estimated: count,
  tokenized: count.positive().optional(),
  strategy: strategySchema.optional(),
  refinement: z
    .strictObject({ skillReferences: count, readReferences: count, namesOnly: count })
    .optional(),
  cached: count.optional(),
  firstDeltaMs: count.optional(),
  actual: count.positive().optional(),
  window: count.positive(),
  createdAt: count,
});
export type ContextMeter = z.infer<typeof contextMeterSchema>;
// Numeric planning evidence only. No prompt fragments or provider payloads.
export const contextWindowPlanSchema = z.strictObject({
  phase: z.enum(["chat", "plan", "act", "edit", "review"]),
  basis: z.enum(["phase", "profile", "history", "length"]),
  inputSource: z.enum(["estimate", "tokenizer", "provider"]),
  inputTokens: count,
  windowTokens: count.positive(),
  reserveTokens: count.positive(),
  maxTokens: count.positive(),
  remainingTokens: count.optional(),
  remainingOutputTokens: count.optional(),
  targetTokens: count.positive(),
  outputTokens: count,
  thinking: z
    .strictObject({
      level: thinkingLevelSchema,
      reasoningTokens: count,
      answerTokens: count,
      observedTokens: count.optional(),
      requestedCap: z.literal("llama-cpp").optional(),
    })
    .optional(),
  limitedBy: z.enum(["target", "route", "reserve", "window", "session", "output"]),
  attempt: count.positive(),
});
export type ContextWindowPlan = z.infer<typeof contextWindowPlanSchema>;
export const outputRejectionSchema = z.strictObject({
  kind: z.enum(["output-limit", "stream-incomplete"]),
  attempt: count.positive(),
  limit: count.positive(),
  outputTokens: count.positive().nullable(),
  nextOutputTokens: count.positive().nullable(),
  action: z.enum(["grow", "narrow", "restart", "stop"]).optional(),
});
export const outputReportSchema = z.strictObject({
  plan: contextWindowPlanSchema.optional(),
  truncations: count.optional(),
  streamInterruptions: count.optional(),
  latestRejection: outputRejectionSchema.optional(),
  retryStarted: z.boolean().optional(),
});
export type OutputReport = z.infer<typeof outputReportSchema>;
export const contextReportSchema = z.strictObject({
  ...outputReportSchema.shape,
  memory: z.array(memoryCardSchema).max(516).optional(),
  meter: contextMeterSchema.optional(),
  cache: z
    .strictObject({ input: count.positive(), cached: count, samples: count.positive() })
    .optional(),
  reviewAvailable: z.boolean().optional(),
  review: contextReviewSchema.optional(),
  branch: branchMemorySchema.optional(),
  policy: contextPolicySchema.optional(),
  pendingRequest: count.positive().optional(),
  sessionId: z.string().uuid(),
  totals: z.strictObject({ auto: count, manual: count, overflow: count, repair: count }),
  latest: contextMeasureSchema.optional(),
  skipped: z
    .enum(["no-gain", "no-history", "no-new-observations", "policy", "cancelled"])
    .optional(),
  pending: z.boolean(),
});
export type ContextReport = z.infer<typeof contextReportSchema>;
