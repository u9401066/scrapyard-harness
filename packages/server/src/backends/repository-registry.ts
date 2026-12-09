import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { RepositoryError } from "../errors.js";

export class RepositoryRegistry {
  constructor(readonly root: string) {}

  async resolve(repoId: string): Promise<string> {
    const normalized = repoId.replaceAll("\\", "/");
    const parts = normalized.split("/");
    if (
      !repoId ||
      path.posix.isAbsolute(normalized) ||
      normalized.includes("\\") ||
      parts.some((part) => part === "" || part === "." || part === "..")
    ) {
      throw new RepositoryError("repository id must be a safe relative path");
    }

    let repositoryRoot: string;
    let candidate: string;
    try {
      repositoryRoot = await fs.realpath(this.root);
      candidate = await fs.realpath(path.join(repositoryRoot, ...parts));
    } catch (error) {
      throw new RepositoryError(
        `registered repository ${JSON.stringify(repoId)} was not found: ${errorMessage(error)}`,
      );
    }
    const relative = path.relative(repositoryRoot, candidate);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new RepositoryError("repository id escapes the configured repository root");
    }
    const stats = await fs.stat(candidate);
    if (!stats.isDirectory()) {
      throw new RepositoryError(
        `registered repository ${JSON.stringify(repoId)} is not a directory`,
      );
    }
    const validation = await execa("git", ["-C", candidate, "rev-parse", "--git-dir"], {
      reject: false,
    });
    if (validation.exitCode !== 0) {
      throw new RepositoryError(
        `registered repository ${JSON.stringify(repoId)} is not a Git repository: ${validation.stderr}`,
      );
    }
    return candidate;
  }

  async list(): Promise<string[]> {
    let stats: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stats = await fs.stat(this.root);
    } catch {
      return [];
    }
    if (!stats.isDirectory()) {
      return [];
    }
    const repositories: string[] = [];
    await this.walk(this.root, this.root, repositories, 0);
    return [...new Set(repositories)].sort();
  }

  private async walk(
    root: string,
    current: string,
    repositories: string[],
    depth: number,
  ): Promise<void> {
    if (depth > 6) {
      return;
    }
    const entries = await fs.readdir(current, { withFileTypes: true });
    const names = new Set(entries.map((entry) => entry.name));
    const isGitDirectory =
      names.has(".git") || (names.has("HEAD") && names.has("objects") && names.has("refs"));
    if (isGitDirectory) {
      repositories.push(path.relative(root, current).split(path.sep).join("/"));
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") {
        continue;
      }
      await this.walk(root, path.join(current, entry.name), repositories, depth + 1);
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
