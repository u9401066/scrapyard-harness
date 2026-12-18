// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { githubWorkLink } from "./github-work.js";
import {
  environmentCheckSchema,
  projectGroupSchema,
  projectNameSchema,
  projectOpenSchema,
} from "./projects.js";

const id = z.string().uuid();
export const workProjectSchema = z.strictObject({
  id,
  name: projectGroupSchema.shape.name,
  repoIds: projectGroupSchema.shape.repoIds,
});
const source = projectOpenSchema.pick({ repoId: true, base: true, sha: true });
const sources = z
  .array(source.extend({ referenceOnly: z.boolean().optional() }))
  .min(1)
  .max(20)
  .refine((a) => new Set(a.map((x) => x.repoId)).size === a.length);
const objective = z.string().trim().min(1).max(2000);
const acceptance = z.string().trim().min(1).max(1200);
const recipe = z.enum(["test", "build-test"]);
const seconds = z.union([z.literal(30), z.literal(60), z.literal(90)]);
export const workEnvironmentSchema = z.strictObject({
  version: z.int().positive(),
  recipe,
  seconds,
  image: z.string(),
  receipt: environmentCheckSchema.nullable(),
});
export type WorkEnvironment = z.infer<typeof workEnvironmentSchema>;
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const note = z.string().trim().min(1).max(500);
export const workMemberSchema = source.extend({
  review: z
    .strictObject({ revision, checkpoint: source.shape.sha.nullable(), note: note.nullable() })
    .nullable(),
  referenceOnly: z.boolean(),
  sessionId: id.nullable(),
  environments: z.array(workEnvironmentSchema),
});
export const workItemSchema = z.strictObject({
  id,
  projectId: id,
  objective,
  acceptance,
  members: z.array(workMemberSchema),
  github: z.array(githubWorkLink),
  leadRepoId: source.shape.repoId.nullable(),
  revision: revision.nullable(),
  accepted: z.boolean(),
  createdAt: z.number(),
});
export const workBoardSchema = z.strictObject({
  projects: z.array(workProjectSchema),
  items: z.array(workItemSchema),
});
const pinned = source.pick({ repoId: true, sha: true }).shape;
export const promoteChatSchema = z.strictObject({
  action: z.literal("promote"),
  id,
  sessionId: id,
  throughSeq: z.int().positive(),
  approved: z.literal(true),
  objective,
  acceptance,
  target: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("project"), projectId: id, ...pinned }),
    z.strictObject({
      kind: z.literal("repository"),
      name: workProjectSchema.shape.name,
      ...pinned,
    }),
    z.strictObject({
      kind: z.literal("fresh"),
      name: workProjectSchema.shape.name,
      repoId: projectNameSchema,
    }),
  ]),
});
export type PromoteChat = z.infer<typeof promoteChatSchema>;

export const workRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("read") }),
  promoteChatSchema,
  z.strictObject({
    action: z.literal("deliver"),
    id,
    repoId: source.shape.repoId,
    revision,
    note,
    approved: z.literal(true),
  }),
  z.strictObject({ action: z.literal("accept"), id, revision, approved: z.literal(true) }),
  z.strictObject({
    action: z.literal("environment"),
    id,
    repoId: source.shape.repoId,
    version: z.int().nonnegative(),
    recipe,
    seconds,
  }),
  z.strictObject({
    action: z.literal("verify"),
    id,
    repoId: source.shape.repoId,
    version: z.int().positive(),
    approved: z.literal(true),
    downloads: z.boolean(),
  }),
  workProjectSchema.extend({ action: z.literal("project") }),
  z.strictObject({
    action: z.literal("create"),
    id,
    projectId: id,
    objective,
    acceptance,
    members: sources,
    leadRepoId: source.shape.repoId.optional(),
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
