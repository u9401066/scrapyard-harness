// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

const id = z.string().uuid();
const audience = z.enum(["board", "all", "explorer", "coder", "verifier"]);
export const plannerGuidanceSchema = z.strictObject({
  audience: z.enum(["all", "coder", "verifier", "explorer"]),
  text: z.string().trim().min(1).max(800),
});
export type PlannerGuidance = z.infer<typeof plannerGuidanceSchema> & { taskId: string };
export type Audience = z.infer<typeof audience>;
const base = { sessionId: id, planSeq: z.number().int().nonnegative(), taskId: id, id };
const content = { audience, text: z.string().trim().min(1).max(800) };
const retryFor = z.number().int().min(2).optional();
const version = z.number().int().positive();
export const plannedNoteSchema = z.strictObject({
  id,
  taskId: id,
  ...content,
  author: z.enum(["WEB", "VSCODE", "orchestrator", "coder"]),
  sourceTask: id.optional(),
  retryFor,
  version,
  withdrawn: z.boolean(),
  receipts: z.array(
    z.strictObject({
      role: z.string(),
      runId: id,
      attempt: z.number().int().nonnegative(),
      at: z.number().int(),
    }),
  ),
});
export type PlannedNote = z.infer<typeof plannedNoteSchema>;
export const workflowRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("gate"),
    sessionId: id,
    taskId: id,
    planSeq: base.planSeq,
    version: z.number().int().nonnegative(),
    attempt: z.number().int().nonnegative(),
    held: z.boolean(),
  }),
  z.strictObject({ action: z.literal("add"), ...base, ...content, retryFor }),
  z.strictObject({ action: z.literal("edit"), ...base, ...content, version }),
  z.strictObject({ action: z.literal("withdraw"), ...base, version }),
  z.strictObject({ action: z.literal("read"), sessionId: id }),
]);
export type WorkflowRequest = z.infer<typeof workflowRequestSchema>;
export const workflowBoardSchema = z.strictObject({
  sessionId: id,
  planSeq: z.number().int().nonnegative(),
  mode: z.enum(["PLAN", "ACT"]),
  notes: z.array(plannedNoteSchema),
  nodes: z.array(
    z.strictObject({
      id,
      title: z.string(),
      verification: z.string(),
      dependencies: z.array(id),
      checkpoint: z.enum(["committed", "promoted", "recovered", "drift", "uncertain"]).optional(),
      status: z.enum(["PENDING", "IN_PROGRESS", "DONE", "BLOCKED"]),
      attempt: z.number().int().nonnegative(),
      gate: z.strictObject({ held: z.boolean(), version: z.number().int().nonnegative() }),
      waiting: z.array(id),
      depth: z.number().int().nonnegative().nullable(),
    }),
  ),
  capabilities: z.array(
    z.strictObject({
      name: z.enum(["locate", "patch", "diagnostics", "test", "external"]),
      provider: z.string().nullable(),
      state: z.enum(["available", "fallback", "unavailable", "unchecked"]),
    }),
  ),
  mcp: z.strictObject({ enabled: z.number(), failed: z.number(), connected: z.number() }),
});
export type WorkflowBoard = z.infer<typeof workflowBoardSchema>;
