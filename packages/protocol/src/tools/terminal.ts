import { z } from "zod";

export const termExecInputSchema = z
  .object({
    command: z.string().trim().min(1).max(500),
    args: z.array(z.string().max(10_000)).max(256).default([]),
    cwd: z.string().trim().min(1).max(2_000).optional(),
    timeoutMs: z.number().int().positive().max(300_000).default(60_000),
    foldMode: z.enum(["auto", "tail", "raw"]).default("auto"),
    maxOutputChars: z.number().int().min(500).max(20_000).default(4_000),
  })
  .strict();
export type TermExecInput = z.infer<typeof termExecInputSchema>;

export const termSessionInputSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("spawn"),
      command: z.string().trim().min(1).max(500),
      args: z.array(z.string().max(10_000)).max(256).default([]),
      cwd: z.string().trim().min(1).max(2_000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("send"),
      sessionId: z.string().uuid(),
      input: z.string().max(20_000),
    })
    .strict(),
  z
    .object({
      action: z.literal("wait_for"),
      sessionId: z.string().uuid(),
      waitForRegex: z.string().max(2_000).optional(),
      timeoutMs: z.number().int().positive().max(120_000).default(15_000),
    })
    .strict(),
  z
    .object({
      action: z.literal("snapshot"),
      sessionId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("kill"),
      sessionId: z.string().uuid(),
    })
    .strict(),
]);
export type TermSessionInput = z.infer<typeof termSessionInputSchema>;

export const testFailureEntrySchema = z
  .object({
    name: z.string(),
    file: z.string().optional(),
    line: z.number().int().positive().optional(),
    message: z.string(),
  })
  .strict();

export const testSummarySchema = z
  .object({
    framework: z.enum(["vitest", "jest", "pytest", "go-test", "cargo-test", "node-test"]),
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative().default(0),
    failures: z.array(testFailureEntrySchema).max(20),
  })
  .strict();
export type TestSummary = z.infer<typeof testSummarySchema>;

export const terminalResultSchema = z
  .object({
    sessionId: z.string().uuid().nullable(),
    exitCode: z.number().int().nullable(),
    timedOut: z.boolean(),
    stdout: z.string(),
    stderr: z.string(),
    snapshot: z.string().nullable(),
    durationMs: z.number().int().nonnegative(),
    logPath: z.string().nullable(),
    testSummary: testSummarySchema.nullable().optional(),
  })
  .strict();
export type TerminalResult = z.infer<typeof terminalResultSchema>;

export const terminalSchemaCatalog = {
  exec: termExecInputSchema,
  session: termSessionInputSchema,
} as const;

export const worktreeProbeSchema = z.strictObject({
  probe: z.enum(["runtime", "workspace"]),
  planSeq: z.number().int().positive(),
});
export type WorktreeProbe = z.infer<typeof worktreeProbeSchema>;
export const worktreeInspectionSchema = worktreeProbeSchema
  .extend({
    sessionId: z.string().uuid(),
    durationMs: z.number().int().nonnegative(),
    node: z.string().regex(/^v\d+\.\d+\.\d+$/),
    workspace: z
      .strictObject({
        files: z.number().int().nonnegative(),
        directories: z.number().int().nonnegative(),
        manifests: z
          .array(
            z.enum(["package.json", "tsconfig.json", "Cargo.toml", "go.mod", "pyproject.toml"]),
          )
          .max(5),
      })
      .optional(),
  })
  .refine((result) => (result.probe === "workspace") === !!result.workspace);
export type WorktreeInspection = z.infer<typeof worktreeInspectionSchema>;
