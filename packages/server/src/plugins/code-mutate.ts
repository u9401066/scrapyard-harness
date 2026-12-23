import type { DshPlugin, PluginBus } from "@scrapyard/plugins";
import { applyPatchInputSchema, astRewriteInputSchema } from "@scrapyard/protocol";
import { z } from "zod";
import type { CodeMutationService } from "../code-mutate/service.js";

export function registerCodeMutationPlugin(bus: PluginBus, service: CodeMutationService): void {
  bus.register({
    name: "scrapyard.code-mutate",
    version: "0.9.0",
    tools: [
      {
        name: "apply_patch",
        implementation: "scrapyard.code_mutate.apply_patch",
        group: "filesystem",
        description:
          "Edit one file. For update pass filePath and patch: <<<<<<< SEARCH\nexact old lines\n=======\nnew lines\n>>>>>>> REPLACE. Omit line-number prefixes. targetSymbol may be Class.method. Checkpoints and diagnostics run automatically.",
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
        description:
          "Prefer for uniform direct-call migrations. Use pattern before($$$ARGS) and rewrite after($$$ARGS), with the same $$$ARGS on both sides to preserve arguments, comments and spacing. Bound scope to the requested glob. dryRun only previews. Match syntax, not symbol bindings.",
        readOnly: false,
        roles: ["coder"],
        inputSchema: z.toJSONSchema(astRewriteInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) =>
          service.astRewrite(scope, astRewriteInputSchema.parse(arguments_)),
      },
    ],
  } satisfies DshPlugin);
}
