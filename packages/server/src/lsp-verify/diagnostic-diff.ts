import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ToolScope } from "@scrapyard/plugins";
import type { LspCheckInput } from "@scrapyard/protocol";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import { isScriptFile } from "../code-search/script-files.js";
import type { DiagnosticResult } from "../code-search/typescript-language-service.js";
import { TypeScriptLanguageService } from "../code-search/typescript-language-service.js";
import { isSensitiveFile, resolveWorkspacePath } from "../code-search/workspace.js";
import type { LspProviderRegistry } from "../lsp/registry.js";
import type { EventStore } from "../store/event-store.js";

export type DiagnosticSnapshot = {
  diagnostics: DiagnosticResult[];
  capturedAt: number;
};

export class DiagnosticVerifier {
  constructor(
    private readonly store: EventStore,
    private readonly backend: GitWorktreeBackend,
    private readonly lsp: LspProviderRegistry,
    private readonly typescript = new TypeScriptLanguageService(),
  ) {}

  async snapshot(
    scope: ToolScope,
    request: LspCheckInput,
    additionalFiles: readonly string[] = [],
  ): Promise<DiagnosticSnapshot> {
    const worktreePath = this.worktree(scope);
    const files = new Set([...(await this.files(worktreePath, request)), ...additionalFiles]);
    const diagnostics: DiagnosticResult[] = [];
    for (const file of files) {
      if (isSensitiveFile(file)) continue;
      if (
        !(await fs
          .stat(path.join(worktreePath, file))
          .then(() => true)
          .catch(() => false))
      ) {
        continue;
      }
      const extension = path.extname(file).toLowerCase();
      if (isScriptFile(file)) {
        diagnostics.push(...(await this.typescript.diagnostics(worktreePath, [file])));
      } else {
        const language = languageForExtension(extension);
        if (!language || !this.hasDiagnosticProvider(language)) {
          continue;
        }
        try {
          const result = await this.lsp.call(
            "lsp",
            "getDiagnostics",
            { uri: pathToFileURL(path.join(worktreePath, file)).href, language },
            scope,
          );
          diagnostics.push(...normalizeExternalDiagnostics(file, result));
        } catch (error) {
          if (isUnattachedNodeError(error)) {
            continue;
          }
          throw error;
        }
      }
    }
    const filtered = diagnostics.filter(
      (diagnostic) => request.severity === "warning" || diagnostic.category === "error",
    );
    return {
      diagnostics: await addContext(worktreePath, filtered),
      capturedAt: Date.now(),
    };
  }

  diff(before: DiagnosticSnapshot, after: DiagnosticSnapshot): DiagnosticResult[] {
    const remaining = new Map<string, number>();
    for (const diagnostic of before.diagnostics) {
      const key = stableDiagnosticKey(diagnostic);
      remaining.set(key, (remaining.get(key) ?? 0) + 1);
    }
    const introduced: DiagnosticResult[] = [];
    for (const diagnostic of after.diagnostics) {
      const key = stableDiagnosticKey(diagnostic);
      const count = remaining.get(key) ?? 0;
      if (count > 0) {
        remaining.set(key, count - 1);
      } else {
        introduced.push(diagnostic);
      }
    }
    return introduced;
  }

  clear(worktreePath?: string): void {
    this.typescript.clear(worktreePath);
  }

  private worktree(scope: ToolScope): string {
    const run = this.store.getAgentRun(scope.agentRunId);
    if (!run.worktreePath) {
      throw new Error(`agent run ${scope.agentRunId} has no worktree`);
    }
    return run.worktreePath;
  }

  private async files(worktreePath: string, request: LspCheckInput): Promise<string[]> {
    if (request.scope === "file") {
      if (!request.filePath) {
        throw new Error("file scope requires filePath");
      }
      return [request.filePath];
    }
    if (request.scope === "modified_files") {
      const modified = await this.backend.runCommand(worktreePath, [
        "git",
        "ls-files",
        "-m",
        "-o",
        "--exclude-standard",
      ]);
      if (modified.exitCode !== 0) {
        throw new Error(modified.stderr);
      }
      return modified.stdout.split("\n").filter(Boolean);
    }
    const tracked = await this.backend.runCommand(worktreePath, ["git", "ls-files"]);
    if (tracked.exitCode !== 0) {
      throw new Error(tracked.stderr);
    }
    return tracked.stdout
      .split("\n")
      .filter(
        (file) =>
          file && (isScriptFile(file) || [".py", ".rs", ".go"].includes(path.extname(file))),
      );
  }

  private hasDiagnosticProvider(language: string): boolean {
    return this.lsp
      .catalog()
      .some(
        (provider) =>
          provider.operations.includes("getDiagnostics") &&
          (provider.languages.includes("*") || provider.languages.includes(language)),
      );
  }
}

function languageForExtension(extension: string): string | null {
  switch (extension) {
    case ".py":
      return "python";
    case ".rs":
      return "rust";
    case ".go":
      return "go";
    case ".java":
      return "java";
    case ".c":
    case ".h":
      return "c";
    case ".cc":
    case ".cpp":
    case ".hpp":
      return "cpp";
    default:
      return null;
  }
}

function isUnattachedNodeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no VS Code node is attached|no LSP provider supports/.test(message);
}

export function diagnosticKey(diagnostic: DiagnosticResult): string {
  return [
    diagnostic.file,
    diagnostic.line,
    diagnostic.character,
    diagnostic.code,
    diagnostic.message,
  ].join(":");
}

function stableDiagnosticKey(diagnostic: DiagnosticResult): string {
  return [diagnostic.file, diagnostic.code, diagnostic.message].join(":");
}

function normalizeExternalDiagnostics(file: string, result: unknown): DiagnosticResult[] {
  const raw = Array.isArray(result)
    ? result
    : result &&
        typeof result === "object" &&
        "diagnostics" in result &&
        Array.isArray(result.diagnostics)
      ? result.diagnostics
      : [];
  const items = raw.flatMap((item) =>
    item && typeof item === "object" && "diagnostics" in item && Array.isArray(item.diagnostics)
      ? item.diagnostics
      : [item],
  );
  return items
    .filter(
      (
        item,
      ): item is {
        message: string;
        severity?: number;
        code?: number | string;
        range?: { start?: { line?: number; character?: number } };
      } =>
        Boolean(
          item && typeof item === "object" && "message" in item && typeof item.message === "string",
        ),
    )
    .map((item) => ({
      file,
      line: item.range?.start?.line ?? 0,
      character: item.range?.start?.character ?? 0,
      message: item.message,
      category:
        item.severity === 1
          ? ("error" as const)
          : item.severity === 2
            ? ("warning" as const)
            : ("message" as const),
      code:
        typeof item.code === "number"
          ? item.code
          : typeof item.code === "string"
            ? Number(item.code) || 0
            : 0,
    }));
}

async function addContext(
  worktreePath: string,
  diagnostics: DiagnosticResult[],
): Promise<DiagnosticResult[]> {
  const lines = new Map<string, string[]>();
  const enriched: DiagnosticResult[] = [];
  for (const diagnostic of diagnostics) {
    let sourceLines = lines.get(diagnostic.file);
    if (!sourceLines) {
      const filePath = await resolveWorkspacePath(worktreePath, diagnostic.file).catch(() => null);
      const text = filePath ? await fs.readFile(filePath, "utf8").catch(() => "") : "";
      sourceLines = text.split("\n");
    }
    lines.set(diagnostic.file, sourceLines);
    const message = diagnostic.message;
    const codeLine = sourceLines[diagnostic.line]?.trim() ?? "";
    enriched.push({
      ...diagnostic,
      message: codeLine ? `${message} [${codeLine}]` : message,
    });
  }
  return enriched;
}
