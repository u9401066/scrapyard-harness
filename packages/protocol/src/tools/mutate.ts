import { z } from "zod";

export const applyPatchInputSchema = z
  .object({
    filePath: z.string().trim().min(1).max(2_000),
    action: z.enum(["create", "update", "delete"]).default("update"),
    patch: z.string().max(1_000_000).optional(),
    targetSymbol: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.action !== "delete" && !input.patch) {
      context.addIssue({
        code: "custom",
        message: "create and update require patch",
        path: ["patch"],
      });
    }
  });
export type ApplyPatchInput = z.infer<typeof applyPatchInputSchema>;

export const astRewriteInputSchema = z
  .object({
    pattern: z.string().trim().min(1).max(20_000),
    rewrite: z.string().max(20_000),
    lang: z.enum(["typescript", "tsx", "javascript"]),
    scope: z.string().trim().min(1).max(2_000).default("src/**"),
    dryRun: z.boolean().default(false),
  })
  .strict();
export type AstRewriteInput = z.infer<typeof astRewriteInputSchema>;

export const mutateToolSchemaCatalog = {
  applyPatch: applyPatchInputSchema,
  astRewrite: astRewriteInputSchema,
} as const;
