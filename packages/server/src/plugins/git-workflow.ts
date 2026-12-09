import type { DshPlugin, PluginBus } from "@scrapyard/plugins";
import {
  gitBlameInputSchema,
  gitBranchDiffInputSchema,
  gitCommitInputSchema,
  gitLogInputSchema,
  gitShowInputSchema,
} from "@scrapyard/protocol";
import { z } from "zod";
import type { GitWorkflowService } from "../git-workflow/service.js";

export function registerGitWorkflowPlugin(bus: PluginBus, service: GitWorkflowService): void {
  bus.register({
    name: "scrapyard.git-workflow",
    version: "0.6.0",
    tools: [
      {
        name: "git.log",
        implementation: "scrapyard.git_workflow.log",
        group: "git",
        description: "Inspect recent commits in the worktree (bounded limit, optional path/grep)",
        readOnly: true,
        inputSchema: z.toJSONSchema(gitLogInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope) => service.log(scope, gitLogInputSchema.parse(arguments_)),
      },
      {
        name: "git.show",
        implementation: "scrapyard.git_workflow.show",
        group: "git",
        description: "Show metadata, file stat, and bounded patch for one Git commit ref",
        readOnly: true,
        inputSchema: z.toJSONSchema(gitShowInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope) => service.show(scope, gitShowInputSchema.parse(arguments_)),
      },
      {
        name: "git.blame",
        implementation: "scrapyard.git_workflow.blame",
        group: "git",
        description: "Inspect bounded line-range Git blame for one file",
        readOnly: true,
        inputSchema: z.toJSONSchema(gitBlameInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope) => service.blame(scope, gitBlameInputSchema.parse(arguments_)),
      },
      {
        name: "git.branch_diff",
        implementation: "scrapyard.git_workflow.branch_diff",
        group: "git",
        description: "Compare the current worktree against a base ref (stat-only or bounded diff)",
        readOnly: true,
        inputSchema: z.toJSONSchema(gitBranchDiffInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope) =>
          service.branchDiff(scope, gitBranchDiffInputSchema.parse(arguments_)),
      },
      {
        name: "git.commit",
        implementation: "scrapyard.git_workflow.commit",
        group: "git",
        description: "Create a hygiene-checked commit on the isolated session worktree in ACT mode",
        readOnly: false,
        roles: ["coder"],
        inputSchema: z.toJSONSchema(gitCommitInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope) =>
          service.commit(scope, gitCommitInputSchema.parse(arguments_)),
      },
    ],
  } satisfies DshPlugin);
}
