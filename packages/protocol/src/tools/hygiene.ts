import { z } from "zod";

export const codeHygieneInputSchema = z
  .object({
    action: z.enum(["fix_modified", "check_only"]).default("fix_modified"),
    scope: z.string().trim().min(1).max(2_000).optional(),
    includeUnsafeFixes: z.boolean().default(false),
  })
  .strict();
export type CodeHygieneInput = z.infer<typeof codeHygieneInputSchema>;

export const codeHygieneSchemaCatalog = {
  codeHygiene: codeHygieneInputSchema,
} as const;
