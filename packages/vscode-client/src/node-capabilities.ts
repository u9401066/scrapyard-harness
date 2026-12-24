// SPDX-License-Identifier: Apache-2.0
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import type { ScrapyardRpcClient } from "@scrapyard/client";
import {
  type IdeTool,
  ideLanguageForFile,
  idePatchRequestSchema,
  ideQuerySchema,
  lspRefactorInputSchema,
  nodeExecRequestSchema,
  portableProjectPath,
} from "@scrapyard/protocol";
import * as vscode from "vscode";
import {
  assertNoSuppression,
  hoverContent,
  runLocalHygiene,
  runProcess,
  serializeLocation,
  serializeRange,
  showNativeDiff,
} from "./node-tools.js";

const denied = () => new Error("僅允許工作樹內的一般專案檔案。");

export async function verifyRoot(root: string) {
  if (!path.isAbsolute(root) || root === path.parse(root).root || (await realpath(root)) !== root)
    throw denied();
}

// Check each component before reading the next one. A create/delete patch may
// refer to a missing path, but it may never cross a link in the existing prefix.
async function allowedFile(root: string, name: string, allowMissing = false) {
  if (!portableProjectPath(name)) return false;
  let target = root;
  const parts = name.split("/");
  for (const [index, part] of parts.entries()) {
    target = path.join(target, part);
    try {
      const stat = await lstat(target);
      if (index === parts.length - 1) {
        return stat.isFile() && stat.nlink === 1 && (await realpath(target)) === target;
      }
      if (!stat.isDirectory()) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return allowMissing;
      throw denied();
    }
  }
  return false;
}

export async function allowedUri(root: string, uri: vscode.Uri) {
  if (uri.scheme !== "file" || uri.authority || uri.query || uri.fragment) return false;
  if (!path.isAbsolute(uri.fsPath) || uri.path.split("/").includes("..")) return false;
  const relative = path.relative(root, uri.fsPath).split(path.sep).join("/");
  return allowedFile(root, relative);
}

async function checkedUri(root: string, input: string) {
  const fileUrl = input.startsWith("file:");
  if (!fileUrl && !portableProjectPath(input)) throw denied();
  const uri = fileUrl ? vscode.Uri.parse(input, true) : vscode.Uri.file(path.join(root, input));
  if (!(await allowedUri(root, uri))) throw denied();
  return uri;
}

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

async function patchFiles(root: string, patch: string, reverse: boolean) {
  const args = ["apply", "--numstat", "-z", ...(reverse ? ["--reverse"] : []), "-"];
  const stat = await runProcess("git", args, root, patch);
  if (stat.exitCode !== 0 || !stat.stdout.endsWith("\0")) throw denied();
  return stat.stdout
    .slice(0, -1)
    .split("\0")
    .map((row) => {
      const name = /^(?:\d+|-)\t(?:\d+|-)\t(.+)$/.exec(row)?.[1];
      if (!name || name.includes("\uFFFD") || !portableProjectPath(name)) throw denied();
      return name;
    });
}

// A shared Remote workspace already contains the server's edit. Compare the
// exact postimage (including deletions, modes and untracked files) without
// touching the user's index. Only a separate clone can lack this checkpoint.
async function sharedSnapshot(
  root: string,
  checkpoint: string,
  paths: Set<string>,
  verify: Verify,
) {
  const probe = await runProcess(
    "git",
    ["cat-file", "--batch-check=%(objecttype)"],
    root,
    checkpoint + "\n",
  );
  verify();
  if (probe.exitCode !== 0) throw denied();
  if (probe.stdout.trim() === checkpoint + " missing") return false;
  if (probe.stdout.trim() !== "commit") throw denied();
  const tree = await runProcess(
    "git",
    ["--literal-pathspecs", "ls-tree", "--full-tree", "-z", checkpoint, "--", ...paths],
    root,
  );
  verify();
  if (tree.exitCode !== 0) throw denied();
  const blobs = new Map<string, string>();
  for (const row of tree.stdout.split("\0").filter(Boolean)) {
    const match = /^(100644|100755) blob ([0-9a-f]+)\t(.+)$/.exec(row);
    if (!match?.[3] || !paths.has(match[3])) throw denied();
    blobs.set(match[3], match[1] + " " + match[2]);
  }
  const present: string[] = [];
  const modes: string[] = [];
  for (const file of paths) {
    const stat = await lstat(path.join(root, file)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw denied();
      return undefined;
    });
    if (!stat && !blobs.has(file)) continue;
    if (!stat?.isFile() || stat.nlink !== 1 || !blobs.has(file)) throw denied();
    present.push(file);
    modes.push(stat.mode & 0o100 ? "100755" : "100644");
  }
  if (present.length) {
    verify();
    const hashes = await runProcess("git", ["hash-object", "--no-filters", "--", ...present], root);
    verify();
    const ids = hashes.stdout.trim().split(/\r?\n/);
    if (
      hashes.exitCode !== 0 ||
      ids.length !== present.length ||
      present.some((name, i) => blobs.get(name) !== modes[i] + " " + ids[i])
    )
      throw new Error("工作樹已偏離同步快照，請重新檢查。");
  }
  return true;
}

async function applyPatch(root: string, verify: Verify, params: Record<string, unknown>) {
  const { patch, checkpoint } = idePatchRequestSchema.parse(params);
  if (
    patch.includes("\0") ||
    /^(?:new|deleted|old) (?:file )?mode (?!100(?:644|755)\r?$)/m.test(patch) ||
    /^index .* 0*1[26][0-7]{4}/m.test(patch)
  )
    throw denied();
  assertNoSuppression(patch);
  // Git names only the destination of a rename/copy in forward --numstat.
  const files = await patchFiles(root, patch, false);
  verify();
  const paths = new Set([...files, ...(await patchFiles(root, patch, true))]);
  async function verifyFiles() {
    await verifyRoot(root);
    for (const file of paths) if (!(await allowedFile(root, file, true))) throw denied();
    verify();
  }
  await verifyFiles();
  const approved = await vscode.window.showWarningMessage(
    checkpoint ? "同步 Scrapyard 工作樹？內容相同時只顯示差異。" : "套用 Scrapyard 的工作樹修補？",
    { modal: true, detail: [root, ...paths].join("\n") },
    "Apply",
  );
  if (approved !== "Apply") throw new Error("已取消本機修補。");
  await verifyFiles();
  if (checkpoint && (await sharedSnapshot(root, checkpoint, paths, verify))) {
    await verifyFiles();
    await showNativeDiff(root, files, verify);
    return { ok: true, current: true };
  }
  const check = await runProcess("git", ["apply", "--check", "--binary", "-"], root, patch);
  if (check.exitCode !== 0) throw new Error("Git 無法檢查修補。");
  await verifyFiles();
  const applied = await runProcess("git", ["apply", "--binary", "-"], root, patch);
  if (applied.exitCode !== 0) throw new Error("Git 未套用修補。");
  await verifyFiles();
  const hygiene = await runLocalHygiene(root, files, verify);
  await showNativeDiff(root, files, verify);
  return { ok: true, hygiene };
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
