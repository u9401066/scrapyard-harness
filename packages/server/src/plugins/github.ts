import type { DshPlugin, PluginBus } from "@scrapyard/plugins";
import {
  githubIssueReadInputSchema,
  githubPrChecksInputSchema,
  githubPrCreateInputSchema,
} from "@scrapyard/protocol";
import { z } from "zod";
import type { GithubCollaborationService } from "../github/service.js";

export function registerGithubPlugin(bus: PluginBus, service: GithubCollaborationService): void {
  bus.register({
    name: "scrapyard.github",
    version: "0.7.0",
    tools: [
      {
        name: "github.issue_read",
        implementation: "scrapyard.github.issue_read",
        group: "git",
        description: "Read a GitHub issue (title, body, labels, comments) to ground planning",
        readOnly: true,
        inputSchema: z.toJSONSchema(githubIssueReadInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope) =>
          service.readIssue(scope, githubIssueReadInputSchema.parse(arguments_)),
      },
      {
        name: "github.pr_checks",
        implementation: "scrapyard.github.pr_checks",
        group: "git",
        description: "Read GitHub pull request CI check statuses and reviewer comments",
        readOnly: true,
        inputSchema: z.toJSONSchema(githubPrChecksInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope) =>
          service.prChecks(scope, githubPrChecksInputSchema.parse(arguments_)),
      },
      {
        name: "github.pr_create",
        implementation: "scrapyard.github.pr_create",
        group: "git",
        description:
          "Push the verified session feature branch and open a draft/ready PR (requires explicit PR_PUSH_APPROVED)",
        readOnly: false,
        roles: ["coder"],
        inputSchema: z.toJSONSchema(githubPrCreateInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope) =>
          service.createPullRequest(scope, githubPrCreateInputSchema.parse(arguments_)),
      },
    ],
  } satisfies DshPlugin);
}
