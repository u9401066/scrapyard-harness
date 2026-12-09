import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ToolScope } from "@scrapyard/plugins";
import type { LspCheckInput } from "@scrapyard/protocol";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import type { DiagnosticResult } from "../code-search/typescript-language-service.js";
import { TypeScriptLanguageService } from "../code-search/typescript-language-service.js";
import { resolveWorkspacePath } from "../code-search/workspace.js";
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

  async snapshot(scope: ToolScope, request: LspCheckInput): Promise<DiagnosticSnapshot> {
    const worktreePath = this.worktree(scope);
    const files = await this.files(worktreePath, request);
    const diagnostics: DiagnosticResult[] = [];
    for (const file of files) {
      if (
        !(await fs
          .stat(path.join(worktreePath, file))
          .then(() => true)
          .catch(() => false))
      ) {
        continue;
      }
      const extension = path.extname(file);
      if ([".ts", ".tsx", ".js", ".jsx"].includes(extension)) {
        diagnostics.push(...(await this.typescript.diagnostics(worktreePath, [file])));
      } else {
        const result = await this.lsp.call(
          "lsp",
          "getDiagnostics",
          { uri: pathToFileURL(path.join(worktreePath, file)).href },
          scope,
        );
        diagnostics.push(...normalizeExternalDiagnostics(file, result));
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
    const baseline = new Set(before.diagnostics.map(diagnosticKey));
    return after.diagnostics.filter((diagnostic) => !baseline.has(diagnosticKey(diagnostic)));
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
          file && [".ts", ".tsx", ".js", ".jsx", ".py", ".rs", ".go"].includes(path.extname(file)),
      );
  }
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
