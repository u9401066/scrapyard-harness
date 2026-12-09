import path from "node:path";
import type { ToolScope } from "@scrapyard/plugins";
import type { LspCheckInput, LspRefactorInput, ToolResult } from "@scrapyard/protocol";
import type {
  RefactorResult,
  TypeScriptLanguageService,
} from "../code-search/typescript-language-service.js";
import type { EventStore } from "../store/event-store.js";
import type { WorkflowEngine } from "../workflow/engine.js";
import type { DiagnosticVerifier } from "./diagnostic-diff.js";

export type LspCheckResult = {
  diagnostics: Awaited<ReturnType<DiagnosticVerifier["snapshot"]>>["diagnostics"];
  introducedOnly: boolean;
  scope: LspCheckInput["scope"];
};

export type LspRefactorResult = {
  toolResult: ToolResult;
  title: string;
  files: string[];
  changes: number;
  introducedDiagnostics: LspCheckResult["diagnostics"];
};

export class LspVerifyService {
  constructor(
    private readonly store: EventStore,
    private readonly workflow: WorkflowEngine,
    private readonly diagnostics: DiagnosticVerifier,
    private readonly typescript: TypeScriptLanguageService,
  ) {}

  async check(scope: ToolScope, input: LspCheckInput): Promise<LspCheckResult> {
    const snapshot = await this.diagnostics.snapshot(scope, input);
    return {
      diagnostics: snapshot.diagnostics,
      introducedOnly: false,
      scope: input.scope,
    };
  }

  async refactor(scope: ToolScope, input: LspRefactorInput): Promise<LspRefactorResult> {
    const worktreePath = this.worktree(scope);
    const extension = path.extname(input.filePath).toLowerCase();
    if (![".ts", ".tsx", ".js", ".jsx"].includes(extension)) {
      throw new Error(
        "lsp_refactor currently requires TypeScript/JavaScript; use the VS Code provider for other languages",
      );
    }
    const before = await this.diagnostics.snapshot(scope, {
      scope: "file",
      filePath: input.filePath,
      severity: "error",
    });
    let refactor: RefactorResult;
    if (input.action === "rename_symbol") {
      if (input.line === undefined || input.character === undefined || !input.newName) {
        throw new Error("rename_symbol requires line, character, and newName");
      }
      refactor = await this.typescript.rename(worktreePath, {
        filePath: input.filePath,
        line: input.line,
        character: input.character,
        newName: input.newName,
      });
    } else if (input.action === "organize_imports") {
      refactor = await this.typescript.organizeImports(worktreePath, input.filePath);
    } else {
      if (input.line === undefined || input.character === undefined) {
        throw new Error("apply_quick_fix requires line and character");
      }
      refactor = await this.typescript.quickFix(worktreePath, {
        filePath: input.filePath,
        line: input.line,
        character: input.character,
        ...(input.fixTitleMatch ? { fixTitleMatch: input.fixTitleMatch } : {}),
      });
    }
    const toolResult = await this.workflow.applyPatchForRun(
      scope.sessionId,
      scope.agentRunId,
      worktreePath,
      refactor.patch,
    );
    this.typescript.clear(worktreePath);
    const after = await this.diagnostics.snapshot(scope, {
      scope: "modified_files",
      severity: "error",
    });
    return {
      toolResult,
      title: refactor.title,
      files: refactor.files,
      changes: refactor.changes,
      introducedDiagnostics: this.diagnostics.diff(before, after),
    };
  }

  private worktree(scope: ToolScope): string {
    const run = this.store.getAgentRun(scope.agentRunId);
    if (run.worktreePath) {
      return run.worktreePath;
    }
    return this.store.getSession(scope.sessionId).worktreePath;
  }
}
