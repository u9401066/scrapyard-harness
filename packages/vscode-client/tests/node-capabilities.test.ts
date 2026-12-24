// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ScrapyardRpcClient } from "@scrapyard/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { registerNodeCapabilities } from "../src/node-capabilities.js";

const host = vi.hoisted(() => ({
  documents: [] as { uri: ReturnType<typeof uri>; isDirty: boolean }[],
  diagnostics: vi.fn(),
  execute: vi.fn(),
  approve: vi.fn(),
  apply: vi.fn(),
}));

vi.mock("vscode", () => ({
  Uri: {
    parse: (url: string) => uri(url),
    file: (file: string) => uri(pathToFileURL(file).href),
    from: (value: unknown) => value,
  },
  Position: class {},
  Range: class {},
  CodeActionKind: {
    QuickFix: { value: "quickfix" },
    SourceOrganizeImports: { value: "source.organizeImports" },
  },
  WorkspaceEdit: class {
    changes: unknown[][] = [];
    replace(...change: unknown[]) {
      this.changes.push(change);
    }
  },
  workspace: { applyEdit: host.apply, textDocuments: host.documents },
  languages: { getDiagnostics: host.diagnostics },
  commands: { executeCommand: host.execute },
  window: { showWarningMessage: host.approve },
}));

function uri(text: string) {
  const url = new URL(text);
  return {
    scheme: url.protocol.slice(0, -1),
    authority: url.host,
    query: url.search,
    fragment: url.hash,
    path: url.pathname,
    fsPath: decodeURIComponent(url.pathname),
    toString: () => url.href,
  };
}

const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
const fix = { action: "apply_quick_fix", filePath: "src/main.ts", line: 0, character: 0 };
const patch = "--- a/src/main.ts\n+++ b/src/main.ts\n@@ -1 +1 @@\n-before\n+after\n";
const edit = (target: ReturnType<typeof uri>) => ({
  size: 1,
  entries: () => [[target, [{ range, newText: "fixed" }]]],
});

async function fixture(allow: (tool: string) => boolean = () => true) {
  vi.resetAllMocks();
  host.documents.length = 0;
  const parent = await mkdtemp(path.join(tmpdir(), "scrapyard-node-"));
  onTestFinished(() => rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, "work");
  await mkdir(path.join(root, "src"), { recursive: true });
  const file = path.join(root, "src/main.ts");
  const external = path.join(parent, "sibling.ts");
  await writeFile(file, "before\n");
  await writeFile(external, "external");
  await symlink(parent, path.join(root, "alias"));
  await link(external, path.join(root, "hard.ts"));
  const at = (name: string) => uri(pathToFileURL(path.resolve(root, name)).href);
  const local = at("src/main.ts");
  const other = at("../sibling.ts");
  const client = new ScrapyardRpcClient("ws://unused.invalid");
  const methods = vi.spyOn(client, "registerMethod");
  let attached = true;
  registerNodeCapabilities(client, (tool) => {
    if (!attached) throw new Error("viewer");
    if (!allow(tool)) throw new Error("tool unavailable");
    return root;
  });
  const calls = new Map(methods.mock.calls);
  const call = async (method: string, params: Record<string, unknown>) => {
    const fn = calls.get("node." + method);
    if (!fn) throw new Error("unknown method");
    return fn(params);
  };
  return {
    root,
    at,
    local,
    other,
    file,
    call,
    detach: () => {
      attached = false;
    },
  };
}

it("[nodes.language] filters active diagnostics by known language without enabling other methods", async () => {
  const { call, local, other, at } = await fixture((tool) => tool === "diagnostics");
  const py = at("src/helper.py");
  const unknown = at("src/unknown.txt");
  await writeFile(py.fsPath, "fixture");
  await writeFile(unknown.fsPath, "fixture");
  host.diagnostics.mockReturnValue(
    [local, other, py, unknown].map((file) => [file, [{ range, message: "fixture", severity: 1 }]]),
  );
  for (const [language, uri] of [
    ["python", py],
    ["typescript", local],
  ] as const)
    await expect(
      call("ide_query", { operation: "getDiagnostics", language }),
    ).resolves.toMatchObject({
      diagnostics: [{ uri: uri.toString() }],
    });
  await expect(
    call("ide_query", { operation: "getDiagnostics", language: "unregistered" }),
  ).rejects.toThrow();
  await expect(
    call("ide_query", { operation: "getDefinition", uri: local.toString(), line: 0, character: 0 }),
  ).rejects.toThrow("tool unavailable");
  for (const method of ["lsp_refactor", "apply_patch", "exec_sandbox"])
    await expect(call(method, {})).rejects.toThrow("tool unavailable");
  expect(host.execute).not.toHaveBeenCalled();
  expect(host.approve).not.toHaveBeenCalled();
});

it("[ide.node] refuses every method before parsing payloads for viewer and detached clients", async () => {
  const { call, detach } = await fixture();
  detach();
  for (const method of ["ide_query", "lsp_refactor", "apply_patch", "exec_sandbox"])
    await expect(call(method, {})).rejects.toThrow("viewer");
  for (const spy of [host.diagnostics, host.execute, host.approve, host.apply])
    expect(spy).not.toHaveBeenCalled();
});

it("[ide.diagnostics] limits diagnostics, definitions and references to regular project files", async () => {
  const { call, at, local, other } = await fixture();
  const hidden = [
    other,
    at(".git/config"),
    at(".env.local"),
    at("alias/sibling.ts"),
    at("hard.ts"),
    uri(local + "?ref=old"),
    uri(local + "#selection"),
    uri("untitled:/draft"),
  ];
  for (const file of hidden)
    await expect(
      call("ide_query", { operation: "getDiagnostics", uri: file.toString() }),
    ).rejects.toThrow();
  expect(host.diagnostics).not.toHaveBeenCalled();
  host.diagnostics.mockReturnValue(
    [local, ...hidden].map((file) => [file, [{ message: "fixture", severity: 1, range }]]),
  );
  await expect(call("ide_query", { operation: "getDiagnostics" })).resolves.toMatchObject({
    diagnostics: [{ uri: local.toString(), diagnostics: [{ message: "fixture" }] }],
  });
  host.execute.mockResolvedValue([
    { uri: other, range },
    { targetUri: local, targetRange: range },
  ]);
  for (const operation of ["getDefinition", "findReferences"]) {
    const result = await call("ide_query", {
      operation,
      uri: local.toString(),
      line: 0,
      character: 0,
    });
    expect(result).toEqual({
      operation,
      [operation === "getDefinition" ? "definitions" : "locations"]: [
        { uri: local.toString(), range },
      ],
    });
  }
});

it("[ide.boundary] refuses provider commands and out-of-scope edits before approval", async () => {
  const { call, local, other } = await fixture();
  for (const action of [
    { edit: edit(other) },
    { edit: edit(local), command: { command: "other.action" } },
    { command: "other.action" },
    { edit: { ...edit(local), size: 2 } },
  ]) {
    host.execute.mockResolvedValueOnce([action]);
    await expect(call("lsp_refactor", fix)).rejects.toThrow();
  }
  expect(host.execute.mock.calls.map(([name]) => name)).toEqual(
    Array(4).fill("vscode.executeCodeActionProvider"),
  );
  expect(host.approve).not.toHaveBeenCalled();
  expect(host.apply).not.toHaveBeenCalled();
});

it("[ide.edits] rebuilds approved edits and rechecks authorization after every confirmation", async () => {
  const { call, local, detach } = await fixture();
  host.execute.mockResolvedValue([{ title: "fix", edit: edit(local) }]);
  await expect(call("lsp_refactor", fix)).rejects.toThrow();
  expect(host.apply).not.toHaveBeenCalled();
  host.approve.mockResolvedValueOnce("套用");
  host.apply.mockResolvedValueOnce(true);
  await expect(call("lsp_refactor", fix)).resolves.toEqual({
    action: fix.action,
    title: "fix",
    files: [local.toString()],
  });
  expect(host.apply).toHaveBeenCalledWith({ changes: [[local, range, "fixed"]] });
  host.approve.mockImplementationOnce(() => {
    detach();
    return "套用";
  });
  await expect(call("lsp_refactor", fix)).rejects.toThrow("viewer");
  expect(host.apply).toHaveBeenCalledTimes(1);
});

it("[ide.recheck] rechecks a refactor target after a symlink replaces it during approval", async () => {
  const { call, local, file } = await fixture();
  host.execute.mockResolvedValueOnce(edit(local));
  host.approve.mockImplementationOnce(async () => {
    await rm(file);
    await symlink("../../sibling.ts", file);
    return "套用";
  });
  await expect(
    call("lsp_refactor", { ...fix, action: "rename_symbol", newName: "updated" }),
  ).rejects.toThrow();
  expect(host.apply).not.toHaveBeenCalled();
});

it("[ide.paths] checks old and new patch paths, existing symlinks and file modes before writing", async () => {
  const { call, file } = await fixture();
  for (const value of [
    patch.replaceAll("src/main.ts", "alias/sibling.ts"),
    patch.replaceAll("src/main.ts", "hard.ts"),
    "diff --git a/.env b/demo.ts\nsimilarity index 100%\nrename from .env\nrename to demo.ts\n",
    "diff --git a/sample b/sample\nnew file mode 120000\n--- /dev/null\n+++ b/sample\n@@ -0,0 +1 @@\n+src/main.ts\n",
  ])
    await expect(call("apply_patch", { patch: value })).rejects.toThrow();
  expect(host.approve).not.toHaveBeenCalled();
  host.approve.mockResolvedValueOnce("Apply");
  await expect(call("apply_patch", { patch })).resolves.toMatchObject({ ok: true });
  expect(await readFile(file, "utf8")).toBe("after\n");
  expect(host.execute).toHaveBeenCalledWith(
    "vscode.diff",
    expect.anything(),
    expect.anything(),
    expect.any(String),
  );
});

async function sharedFixture() {
  const instance = await fixture();
  const { root, file } = instance;
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  await writeFile(file, "after\n");
  git("add", "src/main.ts");
  const tree = git("write-tree");
  const checkpoint = git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit-tree",
    tree,
    "-m",
    "snapshot",
  );
  host.approve.mockResolvedValue("Apply");
  return { ...instance, git, tree, checkpoint };
}

it("[nodes.current] shows the exact shared checkpoint once without reapplying, and refuses intervening edits", async () => {
  const { file, call, checkpoint, git, tree } = await sharedFixture();
  await expect(call("apply_patch", { patch, checkpoint })).resolves.toEqual({
    ok: true,
    current: true,
  });
  expect(await readFile(file, "utf8")).toBe("after\n");
  expect(host.execute).toHaveBeenCalledOnce();
  await writeFile(file, "before\n");
  await expect(call("apply_patch", { patch, checkpoint })).rejects.toThrow();
  expect(await readFile(file, "utf8")).toBe("before\n");
  expect(git("write-tree")).toBe(tree);
  await expect(call("apply_patch", { patch, checkpoint: "0".repeat(40) })).resolves.toMatchObject({
    ok: true,
  });
  expect(await readFile(file, "utf8")).toBe("after\n");
});

it("[fleet.editor] refuses dirty targets in shared or separate worktrees and preserves other open buffers", async () => {
  const { local, other, file, call, checkpoint } = await sharedFixture();
  host.documents.push({ uri: local, isDirty: true });
  await expect(call("apply_patch", { patch, checkpoint })).rejects.toThrow();
  expect(host.execute).not.toHaveBeenCalled();
  expect(host.approve).not.toHaveBeenCalled();
  host.documents.splice(0, 1, { uri: other, isDirty: true });
  await expect(call("apply_patch", { patch, checkpoint })).resolves.toMatchObject({
    current: true,
  });
  await writeFile(file, "before\n");
  host.approve.mockImplementationOnce(() => {
    host.documents.push({ uri: local, isDirty: true });
    return "Apply";
  });
  await expect(call("apply_patch", { patch })).rejects.toThrow();
  expect(await readFile(file, "utf8")).toBe("before\n");
});

it("[fleet.postimage] refuses a patch that does not describe the local checkpoint", async () => {
  const { file, call, checkpoint } = await sharedFixture();
  await expect(
    call("apply_patch", { patch: patch.replace("+after", "+unrelated"), checkpoint }),
  ).rejects.toThrow();
  expect(host.execute).not.toHaveBeenCalled();
  expect(await readFile(file, "utf8")).toBe("after\n");
});

it("[fleet.pending] refuses disk replacements during approval and still permits a fresh legacy patch", async () => {
  const { file, call } = await fixture();
  host.approve.mockImplementationOnce(async () => {
    await writeFile(file + ".new", "before\n");
    await rename(file + ".new", file);
    return "Apply";
  });
  await expect(call("apply_patch", { patch })).rejects.toThrow();
  expect(await readFile(file, "utf8")).toBe("before\n");
  host.approve.mockResolvedValueOnce("Apply");
  await expect(call("apply_patch", { patch })).resolves.toMatchObject({ ok: true });
  expect(await readFile(file, "utf8")).toBe("after\n");
});

it("[fleet.shared] recognizes renamed, deleted, binary, untracked and mode-only changes without writing the index", async () => {
  const { root, file, call } = await fixture();
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
      { cwd: root, encoding: "utf8" },
    );
  const target = (name: string) => path.join(root, "src", name);
  git("init", "-q");
  await writeFile(target("gone.ts"), "old\n");
  await writeFile(target("data.bin"), Buffer.from([0, 1, 2]));
  await writeFile(target("run.sh"), "echo ok\n");
  await chmod(target("run.sh"), 0o644);
  git("add", "src");
  git("commit", "-qm", "fixture");
  await rename(file, target("moved.ts"));
  await rm(target("gone.ts"));
  await writeFile(target("data.bin"), Buffer.from([0, 1, 3]));
  await writeFile(target("new.ts"), "added\n");
  await chmod(target("run.sh"), 0o755);
  git("add", "-A", "--", "src");
  const checkpoint = git("commit-tree", git("write-tree").trim(), "-m", "snapshot").trim();
  const changes = git("diff", "--binary", "-M", "HEAD", checkpoint);
  git("read-tree", "HEAD");
  const index = git("write-tree");
  host.approve.mockResolvedValue("Apply");
  await expect(call("apply_patch", { patch: changes, checkpoint })).resolves.toEqual({
    ok: true,
    current: true,
  });
  expect(git("write-tree")).toBe(index);
  expect(await readFile(target("data.bin"))).toEqual(Buffer.from([0, 1, 3]));
  await writeFile(target("gone.ts"), "local\n");
  await expect(call("apply_patch", { patch: changes, checkpoint })).rejects.toThrow();
  expect(await readFile(target("gone.ts"), "utf8")).toBe("local\n");
  expect(git("write-tree")).toBe(index);
});

it("[fleet.expired] will not acknowledge a shared snapshot when the patch permission disappears during review", async () => {
  const { call, detach, checkpoint, file } = await sharedFixture();
  host.execute.mockImplementationOnce(() => detach());
  await expect(call("apply_patch", { patch, checkpoint })).rejects.toThrow("viewer");
  expect(await readFile(file, "utf8")).toBe("after\n");
});

it("[ide.revoked] never starts a process or applies a patch after the approved node disconnects", async () => {
  for (const [method, params, answer] of [
    ["exec_sandbox", { argv: [process.execPath, "--version"] }, "Run"],
    ["apply_patch", { patch }, "Apply"],
  ] as const) {
    const { call, detach, file } = await fixture();
    host.approve.mockImplementationOnce(() => {
      detach();
      return answer;
    });
    await expect(call(method, params)).rejects.toThrow("viewer");
    expect(await readFile(file, "utf8")).toBe("before\n");
  }
});
