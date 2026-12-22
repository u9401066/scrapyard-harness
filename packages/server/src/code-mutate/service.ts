import type { ToolScope } from "@scrapyard/plugins";
import type { ApplyPatchInput, AstRewriteInput, ToolResult } from "@scrapyard/protocol";
import { isScriptFile } from "../code-search/script-files.js";
import type { TypeScriptLanguageService } from "../code-search/typescript-language-service.js";
import type { DiagnosticVerifier } from "../lsp-verify/diagnostic-diff.js";
import type { EventStore } from "../store/event-store.js";
import type { WorkflowEngine } from "../workflow/engine.js";
import { prepareAstRewrite } from "./ast-rewrite.js";
import { prepareFuzzyPatch } from "./fuzzy-patch.js";

export type MutationResult = {
  toolResult: ToolResult | null;
  introducedDiagnostics: Awaited<ReturnType<DiagnosticVerifier["snapshot"]>>["diagnostics"];
  files: string[];
  dryRun: boolean;
  preview?: string;
};

export class CodeMutationService {
  constructor(
    private readonly store: EventStore,
    private readonly workflow: WorkflowEngine,
    private readonly diagnostics: DiagnosticVerifier,
    private readonly typescript: TypeScriptLanguageService,
  ) {}

  async applyPatch(scope: ToolScope, input: ApplyPatchInput): Promise<MutationResult> {
    const worktreePath = this.worktree(scope);
    const before =
      input.action === "create"
        ? { diagnostics: [], capturedAt: Date.now() }
        : await this.diagnostics.snapshot(scope, {
            scope: "file",
            filePath: input.filePath,
            severity: "error",
          });
    if (input.action === "delete") {
      const references = await this.deleteReferences(worktreePath, input.filePath);
      if (references.length > 0) {
        throw new Error(
          `refusing to delete ${input.filePath}; ${references.length} external reference(s) remain: ${references
            .slice(0, 10)
            .map(
              (reference) => `${reference.file}:${reference.line + 1}:${reference.character + 1}`,
            )
            .join(", ")}`,
        );
      }
    }
    const prepared = await prepareFuzzyPatch(worktreePath, input);
    const result = await this.workflow.applyPatchForRun(
      scope.sessionId,
      scope.agentRunId,
      worktreePath,
      prepared.patch,
    );
    this.typescript.clear(worktreePath);
    const after =
      input.action === "delete"
        ? { diagnostics: [], capturedAt: Date.now() }
        : await this.diagnostics.snapshot(scope, {
            scope: "file",
            filePath: input.filePath,
            severity: "error",
          });
    return {
      toolResult: result,
      introducedDiagnostics: this.diagnostics.diff(before, after),
      files: [input.filePath],
      dryRun: false,
    };
  }

  async astRewrite(scope: ToolScope, input: AstRewriteInput): Promise<MutationResult> {
    const worktreePath = this.worktree(scope);
    const preview = await prepareAstRewrite(worktreePath, input);
    if (input.dryRun || preview.matchCount === 0) {
      return {
        toolResult: null,
        introducedDiagnostics: [],
        files: preview.files,
        dryRun: true,
        preview: preview.patch,
      };
    }
    // Clean targets are absent from git ls-files -m until the first write.
    const before = await this.diagnostics.snapshot(
      scope,
      {
        scope: "modified_files",
        severity: "error",
      },
      preview.files,
    );
    const result = await this.workflow.applyPatchForRun(
      scope.sessionId,
      scope.agentRunId,
      worktreePath,
      preview.patch,
    );
    this.typescript.clear(worktreePath);
    const after = await this.diagnostics.snapshot(
      scope,
      {
        scope: "modified_files",
        severity: "error",
      },
      preview.files,
    );
    return {
      toolResult: result,
      introducedDiagnostics: this.diagnostics.diff(before, after),
      files: preview.files,
      dryRun: false,
    };
  }

  private worktree(scope: ToolScope): string {
    const run = this.store.getAgentRun(scope.agentRunId);
    if (run.worktreePath) {
      return run.worktreePath;
    }
    return this.store.getSession(scope.sessionId).worktreePath;
  }

  private async deleteReferences(worktreePath: string, filePath: string) {
    if (!isScriptFile(filePath)) {
      return [];
    }
    return this.typescript.externalReferences(worktreePath, filePath);
  }
}
