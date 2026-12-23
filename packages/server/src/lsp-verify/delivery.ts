// SPDX-License-Identifier: Apache-2.0
import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import { createUnifiedPatch } from "../code-mutate/unified-diff.js";
import { scriptLanguage } from "../code-search/script-files.js";
import { TypeScriptLanguageService } from "../code-search/typescript-language-service.js";
import { isSensitiveFile } from "../code-search/workspace.js";
import type { ToolPolicy } from "../policy.js";

// A proposal has no write access. Only the scheduler can send the exact
// candidate through the existing ACT, checkpoint and post-tool gates.
export async function proposeDeliveryImport(
  backend: GitWorktreeBackend,
  policy: ToolPolicy,
  root: string,
  base: string,
) {
  const diff = await backend.runCommand(root, [
    "git",
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    base,
    "--",
  ]);
  if (diff.timedOut || diff.exitCode !== 0) throw Error("Cannot inspect pre-delivery changes");
  const files = diff.stdout.split("\0").filter(Boolean);
  const file = files[0];
  if (
    !file ||
    files.length !== 1 ||
    !scriptLanguage(file) ||
    /\.d\.[cm]?ts$/i.test(file) ||
    !/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(file) ||
    isSensitiveFile(file)
  )
    return;
  for (const action of ["filesystem.read_file", "git.diff", "git.show", "apply_patch"]) {
    if (policy.evaluatePermission(action, file).action !== "allow") return;
  }
  const lsp = policy.evaluatePermission("lsp_refactor", file);
  if (lsp.matchedRule && lsp.action !== "allow") return;
  const target = join(root, file);
  const entry = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!entry?.isFile() || entry.size > 128 * 1024 || (await realpath(target)) !== target) return;
  const text = await readFile(target, "utf8");
  if (!text.endsWith("\n") || text.includes("\r") || !/\bimport\s*\{/.test(text)) return;
  const baseFile = await backend.runCommand(root, ["git", "show", base + ":" + file]);
  if (baseFile.timedOut || baseFile.exitCode !== 0 || baseFile.stdout.length > 128 * 1024) return;
  const fixed = await new TypeScriptLanguageService().deliveryImport(
    root,
    file,
    baseFile.stdout,
    text,
  );
  if (!fixed) return;
  const patch = createUnifiedPatch("a/" + file, "b/" + file, text, fixed);
  policy.validatePatch(patch);
  return { file, patch, fixed };
}
