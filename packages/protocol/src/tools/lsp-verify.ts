import { z } from "zod";

export const lspCheckInputSchema = z
  .object({
    scope: z.enum(["file", "modified_files", "workspace"]).default("modified_files"),
    filePath: z.string().trim().min(1).max(2_000).optional(),
    severity: z.enum(["error", "warning"]).default("error"),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.scope === "file" && !input.filePath) {
      context.addIssue({
        code: "custom",
        message: "filePath is required for file scope",
        path: ["filePath"],
      });
    }
  });
export type LspCheckInput = z.infer<typeof lspCheckInputSchema>;

export const lspRefactorInputSchema = z
  .object({
    action: z.enum(["rename_symbol", "apply_quick_fix", "organize_imports"]),
    filePath: z.string().trim().min(1).max(2_000),
    line: z.number().int().nonnegative().optional(),
    character: z.number().int().nonnegative().optional(),
    newName: z.string().trim().min(1).max(500).optional(),
    fixTitleMatch: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      input.action !== "organize_imports" &&
      (input.line === undefined || input.character === undefined)
    ) {
      context.addIssue({
        code: "custom",
        message: `${input.action} requires line and character`,
        path: ["line"],
      });
    }
    if (input.action === "rename_symbol" && !input.newName) {
      context.addIssue({
        code: "custom",
        message: "rename_symbol requires newName",
        path: ["newName"],
      });
    }
  });
export type LspRefactorInput = z.infer<typeof lspRefactorInputSchema>;

export const lspVerifySchemaCatalog = {
  check: lspCheckInputSchema,
  refactor: lspRefactorInputSchema,
} as const;
