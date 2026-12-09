import { pathToFileURL } from "node:url";
import type { ToolScope } from "@scrapyard/plugins";
import type {
  CodeSearchInput,
  ReadSymbolInput,
  RepoMapInput,
  SymbolNavInput,
} from "@scrapyard/protocol";
import type { LspProviderRegistry } from "../lsp/registry.js";
import type { SkillRuntime } from "../skills/runtime.js";
import type { EventStore } from "../store/event-store.js";
import { astContextAt, searchAst } from "./ast-grep.runner.js";
import { findCoChangedFiles } from "./co-change.js";
import { searchHybrid } from "./hybrid-search.js";
import { readSymbol } from "./read-symbol.js";
import { RepositoryGraph } from "./repo-graph.js";
import { buildRepoMap } from "./repo-map.js";
import { searchText } from "./ripgrep.runner.js";
import { TypeScriptLanguageService } from "./typescript-language-service.js";
import { resolveWorkspacePath } from "./workspace.js";

export class CodeSearchService {
  private readonly languageService = new TypeScriptLanguageService();
  private readonly graphCache = new Map<string, { builtAt: number; graph: RepositoryGraph }>();

  constructor(
    private readonly store: EventStore,
    private readonly lsp: LspProviderRegistry,
    private readonly skills: SkillRuntime,
  ) {}

  async repoMap(
    scope: ToolScope,
    input: RepoMapInput,
  ): Promise<Awaited<ReturnType<typeof buildRepoMap>>> {
    return buildRepoMap(this.worktree(scope), input);
  }

  async search(scope: ToolScope, input: CodeSearchInput): Promise<unknown> {
    const worktreePath = this.worktree(scope);
    if (input.mode === "cochange") {
      if (!input.query) {
        throw new Error("cochange search requires a worktree-relative file path");
      }
      return findCoChangedFiles(worktreePath, input.query, input.maxResults);
    }
    if (input.mode === "ast") {
      return {
        mode: "ast",
        matches: await searchAst(worktreePath, input.query, {
          ...(input.scope ? { scope: input.scope } : {}),
          ...(input.language ? { language: input.language } : {}),
          maxResults: input.maxResults,
        }),
      };
    }
    const text = await searchText(worktreePath, input.query, {
      ...(input.scope ? { scope: input.scope } : {}),
      maxResults: input.maxResults,
    });
    if (!text.truncated) {
      text.matches = await Promise.all(
        text.matches.map(async (match) => {
          const context = await astContextAt(worktreePath, match.file, match.line).catch(
            () => undefined,
          );
          return { ...match, ...(context ? { scope: context } : {}) };
        }),
      );
    }
    if (input.mode === "text") {
      return { mode: "text", ...text };
    }
    const semantic = await searchHybrid(worktreePath, input.query, {
      ...(input.scope ? { scope: input.scope } : {}),
      maxResults: input.maxResults,
    });
    return {
      mode: "hybrid",
      text,
      semantic,
      skills: this.skills
        .catalog(worktreePath)
        .filter((skill) => ["search", "filesystem", "code-search"].includes(skill.name)),
    };
  }

  async symbolNav(scope: ToolScope, input: SymbolNavInput): Promise<unknown> {
    const worktreePath = this.worktree(scope);
    if (input.action === "traverse") {
      const graph = await this.graph(worktreePath);
      return graph.traverse(input.entity ?? input.symbolName ?? "", {
        direction: input.direction,
        hops: input.hops,
        relations: input.relations,
      });
    }
    if (!input.filePath) {
      throw new Error(`${input.action} requires filePath`);
    }
    const fileExtension = input.filePath.split(".").at(-1)?.toLowerCase();
    if (fileExtension && ["ts", "tsx", "js", "jsx"].includes(fileExtension)) {
      return this.languageService.query(worktreePath, input);
    }
    const operation =
      input.action === "definition"
        ? "getDefinition"
        : input.action === "references"
          ? "findReferences"
          : input.action === "hover"
            ? "hoverType"
            : "getDiagnostics";
    if (!this.lsp.catalog().some((provider) => provider.operations.includes(operation))) {
      throw new Error(`no LSP provider supports ${input.action} for ${input.filePath}`);
    }
    const lspFile = await resolveWorkspacePath(worktreePath, input.filePath);
    return this.lsp.call(
      "lsp",
      operation,
      {
        uri: pathToFileURL(lspFile).href,
        ...(input.line !== undefined ? { line: input.line } : {}),
        ...(input.character !== undefined ? { character: input.character } : {}),
      },
      scope,
    );
  }

  async readSymbol(
    scope: ToolScope,
    input: ReadSymbolInput,
  ): Promise<Awaited<ReturnType<typeof readSymbol>>> {
    return readSymbol(this.worktree(scope), input);
  }

  private worktree(scope: ToolScope): string {
    const run = this.store.getAgentRun(scope.agentRunId);
    if (!run.worktreePath) {
      throw new Error(`agent run ${scope.agentRunId} has no worktree`);
    }
    return run.worktreePath;
  }

  private async graph(worktreePath: string): Promise<RepositoryGraph> {
    const cached = this.graphCache.get(worktreePath);
    if (cached && Date.now() - cached.builtAt < 30_000) {
      return cached.graph;
    }
    const graph = await RepositoryGraph.build(worktreePath);
    this.graphCache.set(worktreePath, { graph, builtAt: Date.now() });
    return graph;
  }
}
