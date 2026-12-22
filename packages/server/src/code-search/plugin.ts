import type { DshPlugin, PluginBus } from "@scrapyard/plugins";
import {
  codeSearchInputSchema,
  readSymbolInputSchema,
  repoMapInputSchema,
  symbolNavInputSchema,
} from "@scrapyard/protocol";
import { z } from "zod";
import type { CodeSearchService } from "./service.js";

export function registerCodeSearchPlugin(bus: PluginBus, service: CodeSearchService): void {
  bus.register(codeSearchPlugin(service));
}

function codeSearchPlugin(service: CodeSearchService): DshPlugin {
  return {
    name: "scrapyard.code-search",
    version: "0.9.0",
    tools: [
      {
        name: "code_search.repo_map",
        implementation: "scrapyard.code_search.repo_map",
        group: "search",
        description:
          "Build a token-bounded map of exported files, classes, functions, interfaces, and methods",
        readOnly: true,
        inputSchema: z.toJSONSchema(repoMapInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) =>
          service.repoMap(scope, repoMapInputSchema.parse(arguments_)),
      },
      {
        name: "code_search.search",
        implementation: "scrapyard.code_search.search",
        group: "search",
        description:
          "Search text, AST or hybrid with a worktree-relative file, directory or glob. Use src/*.ts for direct files, src/**/*.ts for any depth. Cochange takes a file as query.",
        readOnly: true,
        inputSchema: z.toJSONSchema(codeSearchInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) =>
          service.search(scope, codeSearchInputSchema.parse(arguments_)),
      },
      {
        name: "code_search.symbol_nav",
        implementation: "scrapyard.code_search.symbol_nav",
        group: "lsp",
        description:
          "Navigate definitions/references/hover/diagnostics or traverse the dependency/call graph",
        readOnly: true,
        inputSchema: z.toJSONSchema(symbolNavInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) =>
          service.symbolNav(scope, symbolNavInputSchema.parse(arguments_)),
      },
      {
        name: "code_search.read_symbol",
        implementation: "scrapyard.code_search.read_symbol",
        group: "filesystem",
        description:
          "Requires filePath plus either symbolName (JS/TS function, class or ClassName.method) or both startLine and endLine. For whole files use filesystem.read_file if offered. Line numbers and | are display only.",
        readOnly: true,
        inputSchema: z.toJSONSchema(readSymbolInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) =>
          service.readSymbol(scope, readSymbolInputSchema.parse(arguments_)),
      },
    ],
  };
}
