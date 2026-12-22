import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { isScriptFile } from "./script-files.js";
import { searchGlobs } from "./search-scope.js";

export async function resolveWorkspacePath(
  worktreePath: string,
  relativePath: string,
): Promise<string> {
  if (
    !relativePath ||
    relativePath.includes("\\") ||
    path.posix.isAbsolute(relativePath) ||
    path.posix.normalize(relativePath).startsWith("../")
  ) {
    throw new Error("path must remain inside the session worktree");
  }
  const root = await fs.realpath(worktreePath);
  const resolved = await fs.realpath(path.resolve(root, relativePath));
  const relative = path.relative(root, resolved);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("path escapes the session worktree");
  }
  return resolved;
}

export async function trackedSourceFiles(worktreePath: string, scope?: string): Promise<string[]> {
  const specs = scope ? searchGlobs(scope).map((glob) => `:(top,glob)${glob}`) : [];
  const result = await execa("git", ["-C", worktreePath, "ls-files", "-z", "--", ...specs], {
    reject: false,
  });
  if (result.exitCode !== 0) {
    throw new Error(result.stderr || "git ls-files failed");
  }
  return result.stdout
    .split("\0")
    .filter(Boolean)
    .filter(isScriptFile)
    .filter((file) => !isSensitiveFile(file))
    .sort();
}

const protectedDirectories = [".git", ".ssh", ".aws", ".gnupg", "node_modules", "dist"];
const protectedNames = [".env", ".npmrc", ".pypirc", "credentials.json"];
export const searchExclusions = [
  ...protectedDirectories.map((dir) => `**/${dir}/**`),
  ...protectedNames.map((name) => `**/${name}`),
  "**/.env.*",
];

export function isSensitiveFile(filePath: string): boolean {
  const parts = filePath.split("/");
  const name = parts.at(-1) ?? "";
  return (
    parts.some((part) => protectedDirectories.includes(part)) ||
    protectedNames.includes(name) ||
    name.startsWith(".env.")
  );
}

export function relativePath(worktreePath: string, filePath: string): string {
  return path.relative(worktreePath, filePath).split(path.sep).join("/");
}
