// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import type { ScrapyardRpcClient } from "@scrapyard/client";
import {
  type IdeTool,
  ideLanguageForFile,
  ideQuerySchema,
  lspRefactorInputSchema,
  nodeExecRequestSchema,
} from "@scrapyard/protocol";
import * as vscode from "vscode";
import { applyPatch } from "./node-patch.js";
import { allowedUri, checkedUri, denied, verifyRoot } from "./node-paths.js";
import {
  assertNoSuppression,
  hoverContent,
  runProcess,
  serializeLocation,
  serializeRange,
} from "./node-tools.js";

type Verify = () => void;

async function ideQuery(root: string, verify: Verify, params: Record<string, unknown>) {
  const query = ideQuerySchema.parse(params);
  const uri = query.uri === undefined ? undefined : await checkedUri(root, query.uri);
  verify();
  if (query.operation === "getDiagnostics") {
    const byUri: [vscode.Uri, readonly vscode.Diagnostic[]][] = uri
      ? [[uri, vscode.languages.getDiagnostics(uri)]]
      : vscode.languages.getDiagnostics();
    const results = [];
    for (const [file, diagnostics] of byUri) {
      if (query.language && ideLanguageForFile(file.fsPath) !== query.language) continue;
      if (!(await allowedUri(root, file))) continue;
      results.push({
        uri: file.toString(),
        diagnostics: diagnostics.map((entry) => ({
          message: entry.message,
          severity: entry.severity,
          range: serializeRange(entry.range),
          code: typeof entry.code === "object" ? entry.code.value : entry.code,
          source: entry.source,
        })),
      });
    }
    return { operation: query.operation, diagnostics: results };
  }
  const position = new vscode.Position(query.line, query.character);
  if (query.operation === "getDefinition" || query.operation === "findReferences") {
    const definition = query.operation === "getDefinition";
    const locations = await vscode.commands.executeCommand<
      (vscode.Location | vscode.LocationLink)[]
    >(
      definition ? "vscode.executeDefinitionProvider" : "vscode.executeReferenceProvider",
      uri,
      position,
    );
    const results = [];
    for (const location of locations ?? []) {
      const target =
        "uri" in location
          ? location
          : {
              uri: location.targetUri,
              range: location.targetSelectionRange ?? location.targetRange,
            };
      if (await allowedUri(root, target.uri)) results.push(serializeLocation(target));
    }
    return { operation: query.operation, [definition ? "definitions" : "locations"]: results };
  }
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    uri,
    position,
  );
  return {
    operation: query.operation,
    hovers: (hovers ?? []).map((hover) => ({
      range: hover.range ? serializeRange(hover.range) : null,
      contents: hover.contents.map(hoverContent),
    })),
  };
}

async function refactor(root: string, verify: Verify, params: Record<string, unknown>) {
  const input = lspRefactorInputSchema.parse(params);
  const uri = await checkedUri(root, input.filePath);
  const line = input.line ?? 0;
  const character = input.character ?? 0;
  const rename = input.action === "rename_symbol";
  let edit: vscode.WorkspaceEdit | undefined;
  let title: string | undefined;
  verify();
  if (rename) {
    edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit>(
      "vscode.executeDocumentRenameProvider",
      uri,
      new vscode.Position(line, character),
      input.newName,
    );
  } else {
    const kind =
      input.action === "organize_imports"
        ? vscode.CodeActionKind.SourceOrganizeImports
        : vscode.CodeActionKind.QuickFix;
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      "vscode.executeCodeActionProvider",
      uri,
      new vscode.Range(line, character, line, character),
      kind.value,
    );
    const action = actions?.find(
      (candidate) =>
        !candidate.disabled &&
        !candidate.command &&
        candidate.edit &&
        (!input.fixTitleMatch ||
          candidate.title.toLowerCase().includes(input.fixTitleMatch.toLowerCase())),
    );
    edit = action?.edit;
    title = action?.title;
  }
  verify();
  // WorkspaceEdit.entries() omits file operations. Rebuild from plain text
  // replacements so an opaque provider operation cannot ride along.
  const entries = edit?.entries();
  if (!edit || !entries?.length || entries.length !== edit.size)
    throw new Error("VS Code 未提供可安全套用的文字修改。");
  const safe = new vscode.WorkspaceEdit();
  for (const [target, edits] of entries) {
    if (!(await allowedUri(root, target)) || !edits.length) throw denied();
    for (const change of edits) {
      if (typeof change.newText !== "string") throw denied();
      assertNoSuppression(change.newText.replace(/^/gm, "+ "));
      safe.replace(target, change.range, change.newText);
    }
  }
  const targets = entries.map(([file]) => file);
  verify();
  const answer = await vscode.window.showWarningMessage(
    "套用 VS Code 程式碼修改？",
    {
      modal: true,
      detail: [input.action, root, ...targets.map((file) => path.relative(root, file.fsPath))].join(
        "\n",
      ),
    },
    "套用",
  );
  if (answer !== "套用") throw new Error("已取消本機程式碼修改。");
  await verifyRoot(root);
  for (const target of [uri, ...targets]) if (!(await allowedUri(root, target))) throw denied();
  verify();
  if (!(await vscode.workspace.applyEdit(safe))) throw new Error("VS Code 未套用修改。");
  return {
    action: input.action,
    ...(title ? { title } : {}),
    files: targets.map((file) => file.toString()),
  };
}

async function runApproved(root: string, verify: Verify, params: Record<string, unknown>) {
  const { argv } = nodeExecRequestSchema.parse(params);
  const [command, ...args] = argv;
  if (!command) throw new Error("缺少本機指令。");
  const approved = await vscode.window.showWarningMessage(
    "允許在本機以目前使用者權限執行這個指令？",
    { modal: true, detail: [root, JSON.stringify(argv)].join("\n") },
    "Run",
  );
  if (approved !== "Run") throw new Error("已取消本機指令。");
  await verifyRoot(root);
  verify();
  return runProcess(command, args, root);
}

export function registerNodeCapabilities(
  client: ScrapyardRpcClient,
  requireNode: (tool: IdeTool) => string,
): void {
  const methods = {
    "node.ide_query": ["navigation", ideQuery],
    "node.lsp_refactor": ["refactor", refactor],
    "node.apply_patch": ["patch", applyPatch],
    "node.exec_sandbox": ["command", runApproved],
  } as const;
  for (const [name, [defaultTool, handler]] of Object.entries(methods)) {
    client.registerMethod(name, async (params) => {
      const tool =
        name === "node.ide_query" && params.operation === "getDiagnostics"
          ? "diagnostics"
          : defaultTool;
      const root = requireNode(tool);
      await verifyRoot(root);
      const verify = () => {
        if (requireNode(tool) !== root) throw new Error("工作樹已切換，請重新核對。");
      };
      verify();
      const result = await handler(root, verify, params);
      verify();
      return result;
    });
  }
}
