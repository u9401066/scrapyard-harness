import { z } from "zod";

export const streamDeltaKindSchema = z.enum([
  "reasoning.delta",
  "text.delta",
  "terminal.delta",
  "reasoning.assist",
]);
export type StreamDeltaKind = z.infer<typeof streamDeltaKindSchema>;

export const streamDeltaSchema = z
  .object({
    sessionId: z.string().uuid(),
    agentRunId: z.string().uuid(),
    kind: streamDeltaKindSchema,
    chunk: z.string(),
    stream: z.enum(["stdout", "stderr"]).optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
    timestamp: z.number().int().nonnegative(),
  })
  .strict();
export type StreamDelta = z.infer<typeof streamDeltaSchema>;

export const reasoningCheckpointInputSchema = z
  .object({
    hypothesis: z.string().trim().min(1).max(1_000),
    evidence: z.array(z.string().trim().min(1).max(500)).max(12).default([]),
    assumptions: z.array(z.string().trim().min(1).max(500)).max(12).default([]),
    nextCheck: z.string().trim().min(1).max(500),
  })
  .strict();
export type ReasoningCheckpointInput = z.infer<typeof reasoningCheckpointInputSchema>;

export const reasoningCritiqueInputSchema = z
  .object({
    proposal: z.string().trim().min(1).max(4_000),
    context: z.string().trim().max(4_000).optional(),
    focus: z.enum(["correctness", "edge-cases", "architecture", "all"]).default("all"),
  })
  .strict();
export type ReasoningCritiqueInput = z.infer<typeof reasoningCritiqueInputSchema>;

export const reasoningAdviceSchema = z
  .object({
    verdict: z.enum(["proceed", "steer", "rollback"]),
    severity: z.enum(["info", "warn", "critical"]),
    hint: z.string().trim().min(1).max(2_000),
    detectedSignals: z.array(z.string()).default([]),
    suggestedChecks: z.array(z.string()).default([]),
  })
  .strict();
export type ReasoningAdvice = z.infer<typeof reasoningAdviceSchema>;

export const mcpSearchToolsInputSchema = z
  .object({
    query: z.string().trim().min(1).max(300),
    server: z.string().trim().min(1).max(100).optional(),
    limit: z.number().int().min(1).max(15).default(5),
  })
  .strict();
export type McpSearchToolsInput = z.infer<typeof mcpSearchToolsInputSchema>;
