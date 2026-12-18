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
export const activationIntentSchema = z.enum([
  "search",
  "change",
  "verify",
  "debug",
  "git",
  "github",
  "goals",
  "terminal",
  "mcp",
]);
export type ActivationIntent = z.infer<typeof activationIntentSchema>;
export const discoveryPlugins = ["scrapyard-code-search", "scrapyard-git-workflow"] as const;
export const activationRuleSchema = z
  .strictObject({
    plugin: key,
    role: z.enum(["any", "coder", "explorer", "verifier", "custom", "orchestrator"]),
    intent: activationIntentSchema.or(z.literal("any")),
    includeReads: z.literal(true).optional(),
  })
  .refine(
    (r) => !r.includeReads || (r.intent !== "any" && discoveryPlugins.some((p) => p === r.plugin)),
  );
export type ActivationRule = z.infer<typeof activationRuleSchema>;
export const activationRulesSchema = z
  .array(activationRuleSchema)
  .max(128)
  .refine((rules) => new Set(rules.map((r) => r.plugin)).size === rules.length);
export const activationTraceSchema = z.strictObject({
  visible: names,
  signals: z.array(
    z.strictObject({
      intent: activationIntentSchema,
      source: z.enum(["objective", "task", "steering"]),
      negative: z.boolean(),
    }),
  ),
  decisions: z.array(
    z.strictObject({
      plugin: key,
      rule: activationRuleSchema.optional(),
      reason: z.enum([
        "selected",
        "idle",
        "disabled",
        "role",
        "intent",
        "negative",
        "minimal",
        "limited",
      ]),
      tools: names,
    }),
  ),
});
export type ActivationTrace = z.infer<typeof activationTraceSchema>;
export const recipeSpecSchema = z.strictObject({
  disabled: names,
  conditions: activationRulesSchema.optional(),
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
