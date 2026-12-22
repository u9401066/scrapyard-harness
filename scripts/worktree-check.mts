// SPDX-License-Identifier: Apache-2.0
// Cold candidate worktrees have neither dependencies nor host networking.
// Parse the edited files without importing or executing candidate code.
import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export function checkWorktree(cwd: string) {
  function paths(args: string[]) {
    return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 })
      .split("\0")
      .filter(Boolean);
  }
  const files = new Set([
    ...paths([
      "diff",
      "--no-ext-diff",
      "--name-only",
      "--no-renames",
      "-z",
      "--diff-filter=ACMT",
      "HEAD",
      "--",
    ]),
    ...paths(["ls-files", "--others", "--exclude-standard", "-z", "--"]),
  ]);
  let checked = 0;
  for (const file of files) {
    if (!/\.[cm]?[jt]s$/.test(file)) continue;
    const parts = file.split("/");
    if (
      parts.some(
        (p) =>
          !p || p === "." || p === ".." || /^(\.env($|\.)|\.git$|\.ssh$|\.aws$|\.gnupg$)/i.test(p),
      )
    )
      throw Error("Cannot check protected path");
    let target = cwd;
    for (const part of parts) {
      target = join(target, part);
      if (lstatSync(target).isSymbolicLink()) throw Error("Cannot check symlink");
    }
    if (!lstatSync(target).isFile()) throw Error("Expected a regular source file");
    try {
      const source = readFileSync(target, "utf8");
      const input = file.endsWith("ts")
        ? stripTypeScriptTypes(source, { mode: "transform" })
        : source;
      const type = /[.]c[jt]s$/.test(file) ? "commonjs" : "module";
      const result = spawnSync(process.execPath, ["--check", "--input-type=" + type], {
        cwd,
        input,
        stdio: ["pipe", "ignore", "ignore"],
        timeout: 5000,
      });
      if (result.error || result.status !== 0) throw Error("Invalid syntax");
    } catch {
      throw Error("Node syntax check failed for " + file);
    }
    checked++;
  }
  return checked;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log("Checked " + checkWorktree(process.cwd()) + " changed JavaScript/TypeScript files");
