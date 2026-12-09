import { z } from "zod";

export const goalPrioritySchema = z.enum(["critical", "high", "normal", "low"]);
export type GoalPriority = z.infer<typeof goalPrioritySchema>;

export const subGoalStatusSchema = z.enum([
  "ACTIVE",
  "IN_PROGRESS",
  "VERIFIED",
  "SUPERSEDED",
  "BLOCKED",
]);
export type SubGoalStatus = z.infer<typeof subGoalStatusSchema>;

export const subGoalInputSchema = z
  .object({
    id: z.string().uuid().optional(),
    title: z.string().trim().min(1).max(300),
    acceptanceCriteria: z.array(z.string().trim().min(1).max(500)).max(12).default([]),
    priority: goalPrioritySchema.default("normal"),
    verifierAgent: z.string().trim().min(1).max(100).default("verifier"),
    dependsOn: z.array(z.string().uuid()).max(20).default([]),
  })
  .strict();
export type SubGoalInput = z.infer<typeof subGoalInputSchema>;

export const subGoalSchema = z
  .object({
    id: z.string().uuid(),
    sessionId: z.string().uuid(),
    title: z.string(),
    acceptanceCriteria: z.array(z.string()),
    priority: goalPrioritySchema,
    verifierAgent: z.string(),
    dependsOn: z.array(z.string().uuid()),
    status: subGoalStatusSchema,
    revision: z.number().int().positive(),
    authoredBy: z.enum(["user", "agent"]),
    supersededBy: z.string().uuid().nullable(),
    verificationNote: z.string().nullable(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();
export type SubGoal = z.infer<typeof subGoalSchema>;

export const setGoalsRequestSchema = z
  .object({
    goals: z.array(subGoalInputSchema).min(1).max(30),
    syncTasks: z.boolean().default(true),
  })
  .strict();
export type SetGoalsRequest = z.infer<typeof setGoalsRequestSchema>;

export const goalRevisionOpSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("add"),
      goal: subGoalInputSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("refine"),
      goalId: z.string().uuid(),
      title: z.string().trim().min(1).max(300).optional(),
      acceptanceCriteria: z.array(z.string().trim().min(1).max(500)).min(1).max(12).optional(),
      priority: goalPrioritySchema.optional(),
      verifierAgent: z.string().trim().min(1).max(100).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("supersede"),
      goalId: z.string().uuid(),
      replacement: subGoalInputSchema.optional(),
      reason: z.string().trim().min(1).max(1_000),
    })
    .strict(),
]);
export type GoalRevisionOp = z.infer<typeof goalRevisionOpSchema>;

export const reviseGoalsRequestSchema = z
  .object({
    operations: z.array(goalRevisionOpSchema).min(1).max(20),
    reason: z.string().trim().min(1).max(1_000),
    authoredBy: z.enum(["user", "agent"]).default("user"),
    syncTasks: z.boolean().default(true),
  })
  .strict();
export type ReviseGoalsRequest = z.infer<typeof reviseGoalsRequestSchema>;

export const goalInspectInputSchema = z
  .object({
    includeSuperseded: z.boolean().default(false),
  })
  .strict();
export type GoalInspectInput = z.infer<typeof goalInspectInputSchema>;

export const goalProposeRevisionInputSchema = z
  .object({
    operations: z.array(goalRevisionOpSchema).min(1).max(10),
    reason: z.string().trim().min(1).max(1_000),
  })
  .strict();
export type GoalProposeRevisionInput = z.infer<typeof goalProposeRevisionInputSchema>;

export const goalVerifyInputSchema = z
  .object({
    goalIds: z.array(z.string().uuid()).max(30).optional(),
  })
  .strict();
export type GoalVerifyInput = z.infer<typeof goalVerifyInputSchema>;

export const goalOptionSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    label: z.string().trim().min(1).max(200),
    description: z.string().trim().max(500).default(""),
    tradeoff: z.string().trim().max(500).optional(),
    recommended: z.boolean().default(false),
    operations: z.array(goalRevisionOpSchema).min(1).max(10),
  })
  .strict();
export type GoalOption = z.infer<typeof goalOptionSchema>;

export const goalOptionGroupSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(500).default(""),
    selectionMode: z.enum(["single", "multi"]).default("single"),
    required: z.boolean().default(true),
    allowCustomNote: z.boolean().default(true),
    options: z.array(goalOptionSchema).min(1).max(10),
  })
  .strict();
export type GoalOptionGroup = z.infer<typeof goalOptionGroupSchema>;

export const goalOptionSetStatusSchema = z.enum(["open", "applied", "dismissed"]);
export type GoalOptionSetStatus = z.infer<typeof goalOptionSetStatusSchema>;

export const goalOptionSetSchema = z
  .object({
    id: z.string().uuid(),
    sessionId: z.string().uuid(),
    title: z.string(),
    summary: z.string(),
    proposedBy: z.enum(["user", "planner", "explorer", "coder", "verifier"]),
    groups: z.array(goalOptionGroupSchema),
    status: goalOptionSetStatusSchema,
    selectedOptions: z.record(z.string(), z.array(z.string())).nullable(),
    customNotes: z.record(z.string(), z.string()).nullable(),
    autoSelected: z.boolean(),
    createdAt: z.number().int().nonnegative(),
    resolvedAt: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type GoalOptionSet = z.infer<typeof goalOptionSetSchema>;

export const proposeGoalOptionsInputSchema = z
  .object({
    title: z.string().trim().min(1).max(300),
    summary: z.string().trim().max(1_000).default(""),
    groups: z.array(goalOptionGroupSchema).min(1).max(12),
    waitForSelection: z.boolean().default(true),
    timeoutMs: z.number().int().min(10).max(86_400_000).default(300_000),
    autoSelectRecommendedOnTimeout: z.boolean().default(true),
  })
  .strict();
export type ProposeGoalOptionsInput = z.infer<typeof proposeGoalOptionsInputSchema>;

export const applyGoalOptionsRequestSchema = z
  .object({
    selections: z.record(z.string().min(1), z.array(z.string().min(1)).max(10)),
    customNotes: z.record(z.string().min(1), z.string().trim().max(1_000)).default({}),
    extraGoals: z.array(subGoalInputSchema).max(10).default([]),
    reason: z.string().trim().max(1_000).optional(),
    syncTasks: z.boolean().default(true),
  })
  .strict();
export type ApplyGoalOptionsRequest = z.infer<typeof applyGoalOptionsRequestSchema>;

export const interactiveApprovalSchema = z
  .object({
    id: z.string().uuid(),
    sessionId: z.string().uuid(),
    tool: z.string(),
    summary: z.string(),
    payload: z.record(z.string(), z.unknown()),
    status: z.enum(["pending", "approved", "rejected"]),
    createdAt: z.number().int().nonnegative(),
    resolvedAt: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type InteractiveApproval = z.infer<typeof interactiveApprovalSchema>;

export const resolveInteractiveApprovalRequestSchema = z
  .object({
    approved: z.boolean(),
    note: z.string().trim().max(1_000).optional(),
  })
  .strict();
export type ResolveInteractiveApprovalRequest = z.infer<
  typeof resolveInteractiveApprovalRequestSchema
>;

export const uiNotificationSchema = z
  .object({
    threadId: z.string().uuid(),
    turnId: z.string().uuid(),
    kind: z.enum([
      "thread.updated",
      "turn.started",
      "turn.completed",
      "item.completed",
      "goal.updated",
      "approval.requested",
      "approval.resolved",
    ]),
    summary: z.string(),
    data: z.record(z.string(), z.unknown()),
    timestamp: z.number().int().nonnegative(),
  })
  .strict();
export type UiNotification = z.infer<typeof uiNotificationSchema>;
