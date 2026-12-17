import { z } from "zod";

export const thinkingLevelSchema = z.enum(["off", "low", "medium", "high", "max"]);
export type ThinkingLevel = z.infer<typeof thinkingLevelSchema>;

export const queuedPromptStatusSchema = z.enum(["queued", "dispatched", "cancelled"]);
export type QueuedPromptStatus = z.infer<typeof queuedPromptStatusSchema>;

export const queuedPromptSchema = z
  .object({
    id: z.string().uuid(),
    sessionId: z.string().uuid(),
    sourceClient: z.enum(["OPEN_WEBUI", "WEB", "VSCODE", "SYSTEM"]),
    content: z.string().trim().min(1).max(20_000),
    status: queuedPromptStatusSchema,
    createdAt: z.number().int().nonnegative(),
    dispatchedAt: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type QueuedPrompt = z.infer<typeof queuedPromptSchema>;

export const enqueuePromptRequestSchema = z
  .object({
    content: z.string().trim().min(1).max(20_000),
    sourceClient: z.enum(["OPEN_WEBUI", "WEB", "VSCODE", "SYSTEM"]).default("SYSTEM"),
  })
  .strict();
export type EnqueuePromptRequest = z.infer<typeof enqueuePromptRequestSchema>;

export const sessionControlStateSchema = z
  .object({
    sessionId: z.string().uuid(),
    paused: z.boolean(),
    thinkingLevel: thinkingLevelSchema,
    thinkingBudgetBoostChars: z.number().int().nonnegative(),
    answerNowRequested: z.boolean(),
    ultracode: z.boolean(),
    queuedCount: z.number().int().nonnegative(),
  })
  .strict();
export type SessionControlState = z.infer<typeof sessionControlStateSchema>;

export const setThinkingLevelRequestSchema = z
  .object({
    level: thinkingLevelSchema,
  })
  .strict();
export type SetThinkingLevelRequest = z.infer<typeof setThinkingLevelRequestSchema>;

export const moreThinkingRequestSchema = z
  .object({
    note: z.string().trim().max(1_000).optional(),
  })
  .strict();
export type MoreThinkingRequest = z.infer<typeof moreThinkingRequestSchema>;

export const answerNowRequestSchema = z
  .object({
    note: z.string().trim().max(1_000).optional(),
  })
  .strict();
export type AnswerNowRequest = z.infer<typeof answerNowRequestSchema>;

export const retryTasksRequestSchema = z
  .object({
    taskId: z.string().uuid().optional(),
    bumpThinking: z.boolean().default(false),
    execute: z.boolean().default(true),
  })
  .strict();
export type RetryTasksRequest = z.infer<typeof retryTasksRequestSchema>;

export const ultracodeRequestSchema = z
  .object({
    enabled: z.boolean().default(true),
    objective: z.string().trim().min(1).max(4_000).optional(),
  })
  .strict();
export type UltracodeRequest = z.infer<typeof ultracodeRequestSchema>;
