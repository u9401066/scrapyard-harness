// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { contextPolicySchema } from "./context.js";

export const executionProfileSchema = z.enum(["adaptive", "fast", "thorough", "harness2"]);
export const workExecutionSchema = z.strictObject({
  profile: executionProfileSchema.or(z.literal("inherit")),
  strong: z.boolean(),
});
export type WorkExecution = z.infer<typeof workExecutionSchema>;
const key = z.string().regex(/^[\w.-]{1,128}$/);
const names = z
  .array(key)
  .max(128)
  .refine((ns) => new Set(ns).size === ns.length);
const title = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[\p{L}\p{N} _.-]+$/u);
const revision = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.string().uuid();
export const recipeSpecSchema = z.strictObject({
  disabled: names,
  strategy: contextPolicySchema.shape.strategy.unwrap().or(z.literal("inherit")),
  minimal: z.boolean(),
  editor: contextPolicySchema.shape.editor.unwrap(),
  profile: contextPolicySchema.shape.profile,
});
export type RecipeSpec = z.infer<typeof recipeSpecSchema>;
export const savedRecipeSchema = z.strictObject({
  id,
  title,
  spec: recipeSpecSchema,
  catalog: revision,
});
export const recipeBookSchema = z.strictObject({
  sessionId: id,
  revision,
  catalog: revision,
  current: recipeSpecSchema,
  execution: z
    .strictObject({
      current: workExecutionSchema,
      editable: z.boolean(),
      strongAvailable: z.boolean(),
      roles: z.array(z.strictObject({ agent: key, route: key, fallback: z.boolean() })),
    })
    .optional(),
  items: z.array(savedRecipeSchema).max(24),
  controls: z.array(z.strictObject({ name: key, tools: names })).max(128),
  roles: z.array(z.strictObject({ name: key, tools: names })),
  minimalTools: names,
});
export type RecipeBook = z.infer<typeof recipeBookSchema>;
const write = { sessionId: id, revision };
export const recipeRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), sessionId: id }),
  z.strictObject({
    ...write,
    action: z.literal("compose"),
    id: id.optional(),
    execution: workExecutionSchema,
    approved: z.literal(true),
  }),
  z.strictObject({ ...write, action: z.literal("save"), title, spec: recipeSpecSchema }),
  z.strictObject({ ...write, action: z.literal("apply"), id, approved: z.literal(true) }),
  z.strictObject({ ...write, action: z.literal("delete"), id, approved: z.literal(true) }),
]);
export type RecipeRequest = z.infer<typeof recipeRequestSchema>;
