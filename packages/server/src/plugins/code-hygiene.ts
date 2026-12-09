import type { DshPlugin, PluginBus, ToolScope } from "@scrapyard/plugins";
import { codeHygieneInputSchema } from "@scrapyard/protocol";
import { z } from "zod";
import type { CodeHygieneService } from "../code-hygiene/service.js";
import type { EventStore } from "../store/event-store.js";

export function registerCodeHygienePlugin(
  bus: PluginBus,
  service: CodeHygieneService,
  store: EventStore,
): void {
  bus.register({
    name: "scrapyard.code-hygiene",
    version: "0.4.0",
    tools: [
      {
        name: "code_hygiene",
        implementation: "scrapyard.code_hygiene.run",
        group: "shell",
        description:
          "Fix or check only modified files with the repository's fastest formatter/linter adapter",
        readOnly: false,
        roles: ["coder", "verifier"],
        inputSchema: z.toJSONSchema(codeHygieneInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope: ToolScope) => {
          const run = store.getAgentRun(scope.agentRunId);
          if (!run.worktreePath) {
            throw new Error(`agent run ${scope.agentRunId} has no worktree`);
          }
          const input = codeHygieneInputSchema.parse(arguments_);
          if (
            input.action === "fix_modified" &&
            store.getSession(scope.sessionId).workflowMode !== "ACT"
          ) {
            throw new Error("code_hygiene fix_modified requires ACT mode");
          }
          return service.run(run.worktreePath, input);
        },
      },
    ],
  } satisfies DshPlugin);
}
