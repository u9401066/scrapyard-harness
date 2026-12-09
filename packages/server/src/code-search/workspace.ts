import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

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

export async function trackedSourceFiles(worktreePath: string): Promise<string[]> {
  const result = await execa("git", ["-C", worktreePath, "ls-files", "-z"], {
    reject: false,
  });
  if (result.exitCode !== 0) {
    throw new Error(result.stderr || "git ls-files failed");
  }
  return result.stdout
    .split("\0")
    .filter(Boolean)
    .filter((file) => SOURCE_EXTENSIONS.has(path.extname(file).toLowerCase()))
    .filter((file) => !isSensitiveFile(file))
    .sort();
}

export function isSensitiveFile(filePath: string): boolean {
  const parts = filePath.split("/");
  const name = parts.at(-1) ?? "";
  return (
    parts.some((part) =>
      [".git", ".ssh", ".aws", ".gnupg", "node_modules", "dist"].includes(part),
    ) ||
    [".env", ".npmrc", ".pypirc", "credentials.json"].includes(name) ||
    name.startsWith(".env.")
  );
}

export function relativePath(worktreePath: string, filePath: string): string {
  return path.relative(worktreePath, filePath).split(path.sep).join("/");
}
