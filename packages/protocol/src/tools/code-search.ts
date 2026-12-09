import { z } from "zod";

export const repoMapInputSchema = z
  .object({
    path: z.string().trim().min(1).default("."),
    maxTokens: z.number().int().min(100).max(4_000).default(1_500),
  })
  .strict();
export type RepoMapInput = z.infer<typeof repoMapInputSchema>;

export const codeSearchInputSchema = z
  .object({
    query: z.string().trim().min(1).max(2_000),
    mode: z.enum(["text", "ast", "hybrid", "cochange"]).default("text"),
    scope: z.string().trim().min(1).max(2_000).optional(),
    language: z.enum(["typescript", "tsx", "javascript", "jsx"]).optional(),
    maxResults: z.number().int().min(1).max(50).default(20),
  })
  .strict();
export type CodeSearchInput = z.infer<typeof codeSearchInputSchema>;

export const symbolNavInputSchema = z
  .object({
    action: z.enum(["definition", "references", "hover", "diagnostics", "traverse"]),
    filePath: z.string().trim().min(1).max(2_000).optional(),
    line: z.number().int().nonnegative().optional(),
    character: z.number().int().nonnegative().optional(),
    symbolName: z.string().trim().min(1).max(500).optional(),
    entity: z.string().trim().min(1).max(2_000).optional(),
    direction: z.enum(["in", "out", "both"]).default("both"),
    hops: z.number().int().min(1).max(4).default(2),
    relations: z
      .array(z.enum(["contains", "imports", "invokes", "inherits"]))
      .max(4)
      .default(["contains", "imports", "invokes"]),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.action === "traverse" && !input.entity && !input.symbolName) {
      context.addIssue({
        code: "custom",
        message: "traverse requires entity or symbolName",
        path: ["entity"],
      });
    }
    if (
      ["definition", "references", "hover"].includes(input.action) &&
      (!input.filePath || input.line === undefined || input.character === undefined)
    ) {
      context.addIssue({
        code: "custom",
        message: `${input.action} requires filePath, line, and character`,
        path: ["filePath"],
      });
    }
    if (input.action === "diagnostics" && !input.filePath) {
      context.addIssue({
        code: "custom",
        message: "diagnostics requires filePath",
        path: ["filePath"],
      });
    }
  });
export type SymbolNavInput = z.infer<typeof symbolNavInputSchema>;

export const readSymbolInputSchema = z
  .object({
    filePath: z.string().trim().min(1).max(2_000),
    symbolName: z.string().trim().min(1).max(500).optional(),
    startLine: z.number().int().positive().optional(),
    endLine: z.number().int().positive().optional(),
    includeContext: z.boolean().default(true),
  })
  .strict()
  .superRefine((input, context) => {
    if (!input.symbolName && (input.startLine === undefined || input.endLine === undefined)) {
      context.addIssue({
        code: "custom",
        message: "provide symbolName or both startLine and endLine",
        path: ["symbolName"],
      });
    }
    if (
      input.startLine !== undefined &&
      input.endLine !== undefined &&
      input.endLine < input.startLine
    ) {
      context.addIssue({
        code: "custom",
        message: "endLine must be >= startLine",
        path: ["endLine"],
      });
    }
  });
export type ReadSymbolInput = z.infer<typeof readSymbolInputSchema>;

export const codeSearchSchemaCatalog = {
  repoMap: repoMapInputSchema,
  codeSearch: codeSearchInputSchema,
  symbolNav: symbolNavInputSchema,
  readSymbol: readSymbolInputSchema,
} as const;
