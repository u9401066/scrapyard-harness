import { z } from "zod";

export const readFileInputSchema = z
  .object({
    path: z.string().trim().min(1).max(2_000),
    startLine: z.number().int().min(1).optional(),
    endLine: z.number().int().min(1).optional(),
    withLineNumbers: z.boolean().optional(),
    query: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("Literal search within evidence:// output only"),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "Zero-based UTF-16 offset in evidence:// output, or result offset in evidence://index",
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(4096)
      .optional()
      .describe("Maximum characters for evidence:// reads"),
  })
  .strict();
export type ReadFileInput = z.infer<typeof readFileInputSchema>;

export const listDirInputSchema = z
  .object({
    path: z.string().trim().min(1).max(2_000).default("."),
    glob: z.string().trim().min(1).max(500).optional(),
    maxDepth: z.number().int().min(1).max(8).default(3),
    maxEntries: z.number().int().min(1).max(500).default(200),
  })
  .strict();
export type ListDirInput = z.infer<typeof listDirInputSchema>;

export const moveFileInputSchema = z
  .object({
    from: z.string().trim().min(1).max(2_000),
    to: z.string().trim().min(1).max(2_000),
  })
  .strict();
export type MoveFileInput = z.infer<typeof moveFileInputSchema>;

export const gitLogInputSchema = z
  .object({
    limit: z.number().int().min(1).max(50).default(15),
    path: z.string().trim().min(1).max(2_000).optional(),
    grep: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type GitLogInput = z.infer<typeof gitLogInputSchema>;

export const gitShowInputSchema = z
  .object({
    ref: z.string().trim().min(1).max(200).default("HEAD"),
    maxChars: z.number().int().min(500).max(20_000).default(8_000),
  })
  .strict();
export type GitShowInput = z.infer<typeof gitShowInputSchema>;

export const gitBlameInputSchema = z
  .object({
    filePath: z.string().trim().min(1).max(2_000),
    startLine: z.number().int().min(1).default(1),
    endLine: z.number().int().min(1).max(100_000).default(80),
  })
  .strict();
export type GitBlameInput = z.infer<typeof gitBlameInputSchema>;

export const gitBranchDiffInputSchema = z
  .object({
    baseRef: z.string().trim().min(1).max(200).default("HEAD"),
    statOnly: z.boolean().default(false),
    maxChars: z.number().int().min(500).max(24_000).default(12_000),
  })
  .strict();
export type GitBranchDiffInput = z.infer<typeof gitBranchDiffInputSchema>;

export const gitCommitInputSchema = z
  .object({
    message: z.string().trim().min(3).max(500),
  })
  .strict();
export type GitCommitInput = z.infer<typeof gitCommitInputSchema>;

export const gitLandRequestSchema = z
  .object({
    branchName: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9._/-]{2,120}$/)
      .optional(),
    commitMessage: z.string().trim().min(3).max(500).optional(),
  })
  .strict();
export type GitLandRequest = z.infer<typeof gitLandRequestSchema>;

export const githubIssueReadInputSchema = z
  .object({
    repo: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/),
    number: z.number().int().positive(),
  })
  .strict();
export type GithubIssueReadInput = z.infer<typeof githubIssueReadInputSchema>;

export const githubPrChecksInputSchema = z
  .object({
    repo: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/),
    number: z.number().int().positive(),
  })
  .strict();
export type GithubPrChecksInput = z.infer<typeof githubPrChecksInputSchema>;

export const githubPrCreateInputSchema = z
  .object({
    repo: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/),
    base: z.string().trim().min(1).max(120).default("main"),
    head: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9._/-]{2,120}$/)
      .optional(),
    title: z.string().trim().min(3).max(200),
    body: z.string().max(16_000).optional(),
    draft: z.boolean().default(true),
  })
  .strict();
export type GithubPrCreateInput = z.infer<typeof githubPrCreateInputSchema>;

export const githubApprovePushRequestSchema = z
  .object({
    approved: z.boolean(),
    targetBranch: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
export type GithubApprovePushRequest = z.infer<typeof githubApprovePushRequestSchema>;
