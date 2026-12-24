// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { idePatchRequestSchema, portableProjectPath } from "@scrapyard/protocol";
import * as vscode from "vscode";
import { allowedFile, denied, verifyRoot } from "./node-paths.js";
import { assertNoSuppression, localGit, runLocalHygiene, showNativeDiff } from "./node-tools.js";

type Verify = () => void;

async function patchFiles(root: string, patch: string, reverse: boolean) {
  const args = ["apply", "--numstat", "-z", ...(reverse ? ["--reverse"] : []), "-"];
  const stat = await localGit(args, root, patch);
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

const changed = () => new Error("同步目標已變更，請重新檢查。");

function identity(file: BigIntStats) {
  return [file.dev, file.ino, file.mode, file.nlink, file.size, file.mtimeNs, file.ctimeNs].join(
    ":",
  );
}

// A checkpoint and the diff both describe disk contents, never unsaved editors.
function requireClean(root: string, targets: Set<string>) {
  for (const { uri, isDirty } of vscode.workspace.textDocuments) {
    if (!isDirty || uri.scheme !== "file") continue;
    const relative = path.relative(root, uri.fsPath).split(path.sep).join("/");
    if (targets.has(relative)) throw new Error("同步目標有未儲存的編輯，請先儲存或取消修改。");
  }
}

async function state(root: string, name: string) {
  if (!(await allowedFile(root, name, true))) throw denied();
  try {
    const file = await lstat(path.join(root, name), { bigint: true });
    if (!file.isFile() || file.nlink !== 1n) throw denied();
    return identity(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw denied();
  }
}

// Hash the verified descriptor rather than reopening a checked path in a
// subprocess. Identity and the Git executable bit must survive the read.
async function fileBlob(
  root: string,
  name: string,
  expected: string,
  objectLength: number,
  verify: Verify,
) {
  const file = path.join(root, name);
  const handle = await open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || identity(stat) !== expected || (await realpath(file)) !== file)
      throw changed();
    const hash = createHash(objectLength === 64 ? "sha256" : "sha1");
    hash.update(`blob ${stat.size}\0`);
    for await (const bytes of handle.createReadStream({ autoClose: false })) {
      verify();
      hash.update(bytes);
    }
    if (identity(await handle.stat({ bigint: true })) !== expected) throw changed();
    return (stat.mode & 0o100n ? "100755 " : "100644 ") + hash.digest("hex");
  } finally {
    await handle.close();
  }
}

// A shared Remote workspace already contains the server's edit. Compare the
// exact postimage (including deletions, modes and untracked files) without
// touching the user's index. Only a separate clone can lack this checkpoint.
async function sharedSnapshot(
  root: string,
  checkpoint: string,
  files: Map<string, string>,
  patch: string,
  verify: Verify,
) {
  const paths = new Set(files.keys());
  const probe = await localGit(
    ["cat-file", "--batch-check=%(objecttype)"],
    root,
    checkpoint + "\n",
  );
  verify();
  if (probe.exitCode !== 0) throw denied();
  if (probe.stdout.trim() === checkpoint + " missing") return false;
  if (probe.stdout.trim() !== "commit") throw denied();
  const tree = await localGit(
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
  for (const [name, stamp] of files) {
    verify();
    if (stamp === "missing" && !blobs.has(name)) continue;
    if (
      stamp === "missing" ||
      !blobs.has(name) ||
      (await fileBlob(root, name, stamp, checkpoint.length, verify)) !== blobs.get(name)
    )
      throw changed();
  }
  // A valid but unrelated checkpoint must not acknowledge an unapplied patch.
  verify();
  const reverse = await localGit(["apply", "--reverse", "--check", "--binary", "-"], root, patch);
  if (reverse.exitCode !== 0) throw changed();
  return true;
}

export async function applyPatch(root: string, authorize: Verify, params: Record<string, unknown>) {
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
  authorize();
  const paths = new Set([...files, ...(await patchFiles(root, patch, true))]);
  const recorded = new Map<string, string>();
  function verify() {
    authorize();
    requireClean(root, paths);
  }
  async function verifyFiles() {
    verify();
    await verifyRoot(root);
    for (const file of paths) {
      const stamp = await state(root, file);
      if (recorded.has(file) && recorded.get(file) !== stamp) throw changed();
      recorded.set(file, stamp);
    }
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
  if (checkpoint && (await sharedSnapshot(root, checkpoint, recorded, patch, verify))) {
    await verifyFiles();
    await showNativeDiff(root, files, verify);
    await verifyFiles();
    return { ok: true, current: true };
  }
  const check = await localGit(["apply", "--check", "--binary", "-"], root, patch);
  if (check.exitCode !== 0) throw new Error("Git 無法檢查修補。");
  await verifyFiles();
  const applied = await localGit(["apply", "--binary", "-"], root, patch);
  if (applied.exitCode !== 0) throw new Error("Git 未套用修補。");
  recorded.clear();
  await verifyFiles();
  const hygiene = await runLocalHygiene(root, files, verify);
  await showNativeDiff(root, files, verify);
  verify();
  return { ok: true, hygiene };
}
