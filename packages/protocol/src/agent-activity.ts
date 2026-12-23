// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

// A presentation allowlist, never an authorization to invoke these tools.
// Unknown names may contain arbitrary provider text.
export const activityToolSchema = z.enum([
  "code_search.repo_map",
  "code_search.search",
  "code_search.symbol_nav",
  "code_search.read_symbol",
  "filesystem.read_file",
  "filesystem.list_dir",
  "filesystem.move",
  "lsp.call",
  "skills.activate",
  "apply_patch",
  "terminal.exec",
  "terminal.session",
  "git.status",
  "git.diff",
  "git.log",
  "git.show",
  "git.blame",
  "git.branch_diff",
  "git.commit",
  "lsp_check",
  "code_hygiene",
  "lsp_refactor",
  "ast_rewrite",
  "github.issue_read",
  "github.pr_checks",
  "github.pr_create",
  "goals.inspect",
  "goals.propose_revision",
  "goals.propose_options",
  "goals.verify_subgoal",
  "reasoning.checkpoint",
  "reasoning.critique",
  "mcp.search_tools",
  "mcp.call",
  "other",
]);
export const activityLimits = { runs: 32, events: 48, batch: 16 } as const;
const seq = z.int().positive();
export const runActivityEventSchema = z.strictObject({
  seq,
  at: z.int().nonnegative(),
  kind: z.enum([
    "dispatched",
    "requested",
    "started",
    "succeeded",
    "failed",
    "blocked",
    "guidance",
    "recovered",
    "checkpoint",
    "completed",
    "rejected",
    "interrupted",
    "truncated",
    "reviewed",
    "retry",
  ]),
  tool: activityToolSchema.optional(),
  calls: z
    .array(z.strictObject({ tool: activityToolSchema, revoked: z.boolean() }))
    .max(activityLimits.batch)
    .optional(),
  count: z.int().positive().optional(),
  sources: z.array(z.string().uuid()).max(activityLimits.batch).optional(),
});
export const runActivitySchema = z.strictObject({
  id: z.string().uuid(),
  // Global chat sequence, not the per-session counter. It is a position, not a claim of causality.
  anchor: seq.nullable(),
  taskId: z.string().uuid().optional(),
  attempt: z.int().positive().optional(),
  focus: z.enum(["api", "data", "tests", "safety"]).optional(),
  omitted: z.int().nonnegative(),
  events: z.array(runActivityEventSchema).max(activityLimits.events),
});
export const agentActivitySchema = z.strictObject({
  omitted: z.int().nonnegative(),
  runs: z.array(runActivitySchema).max(activityLimits.runs),
});
export type RunActivityEvent = z.infer<typeof runActivityEventSchema>;
export type RunActivity = z.infer<typeof runActivitySchema>;
export type AgentActivity = z.infer<typeof agentActivitySchema>;
