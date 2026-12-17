import type { DshPlugin, PluginBus } from "@scrapyard/plugins";
import { lspCheckInputSchema, lspRefactorInputSchema } from "@scrapyard/protocol";
import { z } from "zod";
import type { LspVerifyService } from "../lsp-verify/service.js";

export function registerLspVerifyPlugin(bus: PluginBus, service: LspVerifyService): void {
  bus.register({
    name: "scrapyard.lsp-verify",
    version: "0.9.0",
    tools: [
      {
        name: "lsp_check",
        implementation: "scrapyard.lsp_verify.check",
        group: "lsp",
        description:
          "Check one file, modified files, or the workspace and return bounded diagnostics",
        readOnly: true,
        roles: ["coder", "verifier", "explorer"],
        inputSchema: z.toJSONSchema(lspCheckInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) =>
          service.check(scope, lspCheckInputSchema.parse(arguments_)),
      },
      {
        name: "lsp_refactor",
        implementation: "scrapyard.lsp_verify.refactor",
        group: "lsp",
        description:
          "Rename a symbol, organize imports, or apply one compiler quick fix using deterministic edits. For a TypeScript/JavaScript rename, use rename_symbol with the zero-based line and character on the declaration identifier and newName. One call updates linked references across files.",
        readOnly: false,
        roles: ["coder"],
        inputSchema: z.toJSONSchema(lspRefactorInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) =>
          service.refactor(scope, lspRefactorInputSchema.parse(arguments_)),
      },
    ],
  } satisfies DshPlugin);
}
