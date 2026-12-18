// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

const id = z.string().uuid();
export const workflowRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("read"), sessionId: id }),
]);
export type WorkflowRequest = z.infer<typeof workflowRequestSchema>;
export const workflowBoardSchema = z.strictObject({
  sessionId: id,
  planSeq: z.number().int().nonnegative(),
  mode: z.enum(["PLAN", "ACT"]),
  nodes: z.array(
    z.strictObject({
      id,
      title: z.string(),
      verification: z.string(),
      dependencies: z.array(id),
      status: z.enum(["PENDING", "IN_PROGRESS", "DONE", "BLOCKED"]),
      attempt: z.number().int().nonnegative(),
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
