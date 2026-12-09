import type { DshPlugin, PluginBus } from "@scrapyard/plugins";
import { applyPatchInputSchema, astRewriteInputSchema } from "@scrapyard/protocol";
import { z } from "zod";
import type { CodeMutationService } from "../code-mutate/service.js";

export function registerCodeMutationPlugin(bus: PluginBus, service: CodeMutationService): void {
  bus.register({
    name: "scrapyard.code-mutate",
    version: "0.3.0",
    tools: [
      {
        name: "apply_patch",
        implementation: "scrapyard.code_mutate.apply_patch",
        group: "filesystem",
        description:
          "Atomically create, fuzzy-update, or delete one tracked file with checkpoint, formatter, and diagnostic hooks",
        readOnly: false,
        roles: ["coder"],
        inputSchema: z.toJSONSchema(applyPatchInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) =>
          service.applyPatch(scope, applyPatchInputSchema.parse(arguments_)),
      },
      {
        name: "ast_rewrite",
        implementation: "scrapyard.code_mutate.ast_rewrite",
        group: "filesystem",
        description: "Preview or atomically rewrite matching AST nodes across a bounded file glob",
        readOnly: false,
        roles: ["coder"],
        inputSchema: z.toJSONSchema(astRewriteInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) =>
          service.astRewrite(scope, astRewriteInputSchema.parse(arguments_)),
      },
    ],
  } satisfies DshPlugin);
}
