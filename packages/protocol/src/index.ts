import { z } from "zod";

export const HARNESS_VERSION = "0.3.0" as const;

export const workflowModeSchema = z.enum(["PLAN", "ACT"]);
export type WorkflowMode = z.infer<typeof workflowModeSchema>;

export const sessionStatusSchema = z.enum(["RUNNING", "WAITING_APPROVAL", "COMPLETED", "FAILED"]);
export type SessionStatus = z.infer<typeof sessionStatusSchema>;

export const executionModeSchema = z.enum(["REMOTE_REPO", "VSCODE_LOCAL"]);
export type ExecutionMode = z.infer<typeof executionModeSchema>;

export const taskStatusSchema = z.enum(["PENDING", "IN_PROGRESS", "BLOCKED", "DONE"]);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const agentRoleSchema = z.enum(["orchestrator", "explorer", "coder", "verifier", "custom"]);
export type AgentRole = z.infer<typeof agentRoleSchema>;

export const eventTypeSchema = z.enum([
  "SESSION_CREATED",
  "MODEL_REQUESTED",
  "PLAN_CREATED",
  "PLAN_APPROVED",
  "PLAN_REJECTED",
  "TOOL_PROPOSED",
  "TOOL_RESULT",
  "HOOK_RESULT",
  "CHECKPOINT_CREATED",
  "CHECKPOINT_RESTORED",
  "TASK_UPDATED",
  "COMPLETED",
  "FAILED",
]);
export type EventType = z.infer<typeof eventTypeSchema>;

export const planTaskSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().trim().min(1).max(200),
    verification: z.string().trim().min(1).max(500),
  })
  .strict();
export type PlanTask = z.infer<typeof planTaskSchema>;

export const planSpecSchema = z
  .object({
    objective: z.string().trim().min(1).max(4_000),
    summary: z.string().trim().min(1).max(8_000),
    tasks: z.array(planTaskSchema).min(1).max(100),
  })
  .strict();
export type PlanSpec = z.infer<typeof planSpecSchema>;

export const sessionSchema = z
  .object({
    id: z.string().uuid(),
    externalChatId: z.string().min(1).max(500).nullable(),
    repoId: z.string(),
    repoPath: z.string(),
    worktreePath: z.string(),
    executionMode: executionModeSchema,
    workflowMode: workflowModeSchema,
    harnessVersion: z.string(),
    status: sessionStatusSchema,
    version: z.number().int().nonnegative(),
    plan: planSpecSchema.nullable(),
    lastError: z.string().nullable(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();
export type Session = z.infer<typeof sessionSchema>;

export const eventSchema = z
  .object({
    seq: z.number().int().positive(),
    sessionId: z.string().uuid(),
    sessionSeq: z.number().int().positive(),
    agentRunId: z.string().uuid(),
    sourceClient: z.enum(["OPEN_WEBUI", "VSCODE", "SYSTEM"]),
    eventType: eventTypeSchema,
    checkpointSha: z
      .string()
      .regex(/^[0-9a-f]{40,64}$/)
      .nullable(),
    payload: z.record(z.string(), z.unknown()),
    payloadSha256: z.string().regex(/^[0-9a-f]{64}$/),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type EventRecord = z.infer<typeof eventSchema>;

export const taskSchema = z
  .object({
    id: z.string().uuid(),
    sessionId: z.string().uuid(),
    assignedRunId: z.string().uuid().nullable(),
    title: z.string(),
    status: taskStatusSchema,
    artifact: z.record(z.string(), z.unknown()).nullable(),
    attempt: z.number().int().nonnegative(),
    error: z.string().nullable(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();
export type TaskRecord = z.infer<typeof taskSchema>;

export const agentRunSchema = z
  .object({
    id: z.string().uuid(),
    sessionId: z.string().uuid(),
    parentRunId: z.string().uuid().nullable(),
    role: agentRoleSchema,
    worktreePath: z.string().nullable(),
    modelId: z.string(),
    promptTokens: z.number().int().nonnegative(),
    cachedTokens: z.number().int().nonnegative(),
    completionTokens: z.number().int().nonnegative(),
    wallTimeMs: z.number().int().nonnegative(),
    status: z.enum(["running", "completed", "failed"]),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type AgentRunRecord = z.infer<typeof agentRunSchema>;

export const checkpointSchema = z
  .object({
    id: z.string().uuid(),
    sessionId: z.string().uuid(),
    sha: z.string().regex(/^[0-9a-f]{40,64}$/),
    parentSha: z.string().regex(/^[0-9a-f]{40,64}$/),
    treeSha: z.string().regex(/^[0-9a-f]{40,64}$/),
    label: z.string(),
    eventSeq: z.number().int().positive().nullable(),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type CheckpointRecord = z.infer<typeof checkpointSchema>;

export const commandResultSchema = z
  .object({
    argv: z.array(z.string()),
    exitCode: z.number().int(),
    stdout: z.string(),
    stderr: z.string(),
    timedOut: z.boolean(),
  })
  .strict();
export type CommandResult = z.infer<typeof commandResultSchema>;

export const hookRunResultSchema = z
  .object({
    command: z.string(),
    matched: z.boolean(),
    result: commandResultSchema.nullable(),
  })
  .strict();
export type HookRunResult = z.infer<typeof hookRunResultSchema>;

export const toolResultSchema = z
  .object({
    toolCallId: z.string().uuid(),
    ok: z.boolean(),
    beforeCheckpointSha: z
      .string()
      .regex(/^[0-9a-f]{40,64}$/)
      .nullable(),
    afterCheckpointSha: z
      .string()
      .regex(/^[0-9a-f]{40,64}$/)
      .nullable(),
    hooks: z.array(hookRunResultSchema),
    error: z.string().nullable(),
    resumed: z.boolean(),
  })
  .strict();
export type ToolResult = z.infer<typeof toolResultSchema>;

export const createSessionRequestSchema = z
  .object({
    repoId: z.string().trim().min(1).max(500),
    externalChatId: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type CreateSessionRequest = z.infer<typeof createSessionRequestSchema>;

export const generatePlanRequestSchema = z
  .object({
    objective: z.string().trim().min(1).max(4_000),
  })
  .strict();

export const submitPlanRequestSchema = z.object({ plan: planSpecSchema }).strict();
export const approvalRequestSchema = z.object({ approved: z.boolean() }).strict();
export const applyPatchRequestSchema = z
  .object({
    patch: z.string().min(1).max(1_000_000),
  })
  .strict();
export const restoreCheckpointRequestSchema = z
  .object({
    checkpointSha: z.string().regex(/^[0-9a-f]{40,64}$/),
  })
  .strict();
export const sessionParamsSchema = z.object({ sessionId: z.string().uuid() }).strict();
export const eventQuerySchema = z
  .object({
    afterSeq: z.coerce.number().int().nonnegative().default(0),
    limit: z.coerce.number().int().positive().max(1_000).default(500),
  })
  .strict();

export const PLAN_SPEC_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["objective", "summary", "tasks"],
  properties: {
    objective: { type: "string", minLength: 1, maxLength: 4_000 },
    summary: { type: "string", minLength: 1, maxLength: 8_000 },
    tasks: {
      type: "array",
      minItems: 1,
      maxItems: 100,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "title", "verification"],
        properties: {
          id: { type: "string", format: "uuid" },
          title: { type: "string", minLength: 1, maxLength: 200 },
          verification: { type: "string", minLength: 1, maxLength: 500 },
        },
      },
    },
  },
} as const;
