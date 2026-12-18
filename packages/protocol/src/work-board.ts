// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { projectGroupSchema, projectOpenSchema } from "./projects.js";

const id = z.string().uuid();
export const workProjectSchema = z.strictObject({
  id,
  name: projectGroupSchema.shape.name,
  repoIds: projectGroupSchema.shape.repoIds,
});
const source = projectOpenSchema.pick({ repoId: true, base: true, sha: true });
const sources = z
  .array(source)
  .min(1)
  .max(20)
  .refine((a) => new Set(a.map((x) => x.repoId)).size === a.length);
const objective = z.string().trim().min(1).max(2000);
const acceptance = z.string().trim().min(1).max(1200);
const member = source.extend({ sessionId: id.nullable() });
export const workItemSchema = z.strictObject({
  id,
  projectId: id,
  objective,
  acceptance,
  members: z.array(member),
  createdAt: z.number(),
});
export const workBoardSchema = z.strictObject({
  projects: z.array(workProjectSchema),
  items: z.array(workItemSchema),
});
export const workRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("read") }),
  workProjectSchema.extend({ action: z.literal("project") }),
  z.strictObject({
    action: z.literal("create"),
    id,
    projectId: id,
    objective,
    acceptance,
    members: sources,
  }),
  z.strictObject({
    action: z.literal("start"),
    id,
    repoId: source.shape.repoId,
    approved: z.literal(true),
  }),
]);
export type WorkRequest = z.infer<typeof workRequestSchema>;
export type WorkItem = z.infer<typeof workItemSchema>;
export type WorkBoard = z.infer<typeof workBoardSchema>;
