import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CheckpointRecord, CommandResult } from "@scrapyard/protocol";
import { execa } from "execa";
import { CheckpointError, RepositoryError } from "../errors.js";
import { sanitizedChildEnv } from "../terminal/env.js";
import { offlineCommand } from "../terminal/offline.js";

const MAX_OUTPUT_BYTES = 1_000_000;

export class GitWorktreeBackend {
  constructor(
    readonly worktreeRoot: string,
    readonly commandTimeoutSeconds: number,
  ) {}

  async createWorktree(repoPath: string, worktreeId: string, baseRef = "HEAD"): Promise<string> {
    await fs.mkdir(this.worktreeRoot, { recursive: true });
    const worktreePath = path.resolve(this.worktreeRoot, worktreeId);
    if (path.dirname(worktreePath) !== path.resolve(this.worktreeRoot)) {
      throw new RepositoryError("worktree path escapes the configured data directory");
    }
    try {
      await fs.stat(worktreePath);
      throw new RepositoryError(`worktree already exists for session ${worktreeId}`);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
    }
    await this.git(repoPath, ["worktree", "add", "--detach", worktreePath, baseRef]);
    return worktreePath;
  }

  async createSessionWorktree(
    repoPath: string,
    sessionId: string,
    baseRef = "HEAD",
  ): Promise<string> {
    await fs.mkdir(this.worktreeRoot, { recursive: true });
    const worktreePath = path.resolve(this.worktreeRoot, sessionId);
    if (path.dirname(worktreePath) !== path.resolve(this.worktreeRoot)) {
      throw new RepositoryError("worktree path escapes the configured data directory");
    }
    try {
      await fs.stat(worktreePath);
      throw new RepositoryError(`worktree already exists for session ${sessionId}`);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
    }
    const branchName = `scrapyard/session/${sessionId}`;
    await this.git(repoPath, ["worktree", "add", "-b", branchName, worktreePath, baseRef]);
    return worktreePath;
  }

  async headSha(worktreePath: string): Promise<string> {
    return (await this.git(worktreePath, ["rev-parse", "HEAD"])).stdout.trim();
  }

  // A receipt is valid only on the expected session ref, with exactly one
  // parent and the tree reviewed before Git ran the repository's hooks.
  async verifyTaskCommit(
    repo: string,
    worktree: string,
    checkpoint: CheckpointRecord,
    nonce: string,
  ): Promise<string | null> {
    const ref = `refs/heads/scrapyard/session/${checkpoint.sessionId}`;
    if (
      path.resolve(this.worktreeRoot, checkpoint.sessionId) !== worktree ||
      (await fs.realpath(worktree)) !== worktree
    )
      return null;
    const read = async (...args: string[]) =>
      (
        await this.git(worktree, ["--no-replace-objects", "-c", "core.fsmonitor=false", ...args])
      ).stdout.trimEnd();
    if ((await read("symbolic-ref", "HEAD")) !== ref) return null;
    const [sha, parent, tree, ...message] = (
      await read("show", "-s", "--no-show-signature", "--format=%H%n%P%n%T%n%B", "HEAD")
    ).split("\n");
    if (
      !sha ||
      parent !== checkpoint.parentSha ||
      tree !== checkpoint.treeSha ||
      message.at(-1) !== `Scrapyard-Receipt: ${nonce}` ||
      (await read("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"))
    )
      return null;
    const tip = (await this.git(repo, ["rev-parse", "--verify", ref])).stdout.trim();
    return tip === sha &&
      (await this.headSha(worktree)) === sha &&
      (await read("symbolic-ref", "HEAD")) === ref
      ? sha
      : null;
  }

  async commitWorktree(worktreePath: string, message: string): Promise<string> {
    const environment = {
      GIT_AUTHOR_NAME: "scrapyard-harness",
      GIT_AUTHOR_EMAIL: "scrapyard@localhost",
      GIT_COMMITTER_NAME: "scrapyard-harness",
      GIT_COMMITTER_EMAIL: "scrapyard@localhost",
    };
    await this.git(worktreePath, ["add", "-A", "--", "."], undefined, environment);
    const status = await this.git(worktreePath, ["status", "--porcelain"]);
    if (!status.stdout.trim()) {
      return this.headSha(worktreePath);
    }
    await this.git(worktreePath, ["commit", "-m", message], undefined, environment);
    return this.headSha(worktreePath);
  }

  async removeBranch(repoPath: string, branchName: string): Promise<void> {
    await this.runCommand(repoPath, ["git", "branch", "-D", branchName]);
  }

  async removeWorktree(repoPath: string, worktreePath: string): Promise<void> {
    try {
      await fs.stat(worktreePath);
    } catch {
      return;
    }
    await this.git(repoPath, ["worktree", "remove", "--force", worktreePath]);
  }

  async repositorySummary(worktreePath: string): Promise<string> {
    const files = (await this.git(worktreePath, ["ls-files", "--"])).stdout
      .split("\n")
      .filter(Boolean);
    const visible = files.slice(0, 120);
    const summary = ["Tracked files (up to 120):", ...visible.map((file) => `- ${file}`)];
    for (const candidate of ["README.md", "package.json", "pyproject.toml"]) {
      const candidatePath = path.join(worktreePath, candidate);
      try {
        const content = await fs.readFile(candidatePath, "utf8");
        summary.push("", `${candidate} preview:`, content.slice(0, 5_000));
        break;
      } catch {
        // Probe the next conventional summary file.
      }
    }
    if (files.length > visible.length) {
      summary.push(`... ${files.length - visible.length} more tracked files`);
    }
    return summary.join("\n");
  }

  async applyPatch(worktreePath: string, patch: string): Promise<void> {
    await this.git(
      worktreePath,
      ["apply", "--check", "--binary", "--whitespace=nowarn", "-"],
      patch,
    );
    await this.git(worktreePath, ["apply", "--binary", "--whitespace=nowarn", "-"], patch);
  }

  // Harness² promotes a verified tree without committing it. Compare via a
  // temporary index just as Shadow Git does, without advancing any ref.
  async matchesPromotion(
    repo: string,
    worktree: string,
    sessionId: string,
    head: string,
    tree: string,
  ) {
    if (
      path.resolve(this.worktreeRoot, sessionId) !== worktree ||
      (await fs.realpath(worktree)) !== worktree
    )
      return false;
    const ref = `refs/heads/scrapyard/session/${sessionId}`;
    const branch = async () => (await this.git(worktree, ["symbolic-ref", "HEAD"])).stdout.trim();
    if ((await branch()) !== ref || (await this.headSha(worktree)) !== head) return false;
    return this.withSnapshot(worktree, async (treeSha, parentSha) => {
      return (
        parentSha === head &&
        treeSha === tree &&
        (await this.git(repo, ["rev-parse", "--verify", ref])).stdout.trim() === head &&
        (await this.headSha(worktree)) === head &&
        (await branch()) === ref
      );
    });
  }

  private async withSnapshot<T>(
    worktreePath: string,
    read: (treeSha: string, parentSha: string, environment: Record<string, string>) => Promise<T>,
  ): Promise<T> {
    const temporaryDirectory = await fs.mkdtemp(path.join(tmpdir(), "scrapyard-index-"));
    const indexPath = path.join(temporaryDirectory, "index");
    const environment = {
      GIT_INDEX_FILE: indexPath,
      GIT_AUTHOR_NAME: "scrapyard-harness",
      GIT_AUTHOR_EMAIL: "scrapyard@localhost",
      GIT_COMMITTER_NAME: "scrapyard-harness",
      GIT_COMMITTER_EMAIL: "scrapyard@localhost",
    };
    try {
      await this.git(worktreePath, ["read-tree", "HEAD"], undefined, environment);
      await this.git(worktreePath, ["add", "-A", "--", "."], undefined, environment);
      const treeSha = (
        await this.git(worktreePath, ["write-tree"], undefined, environment)
      ).stdout.trim();
      const parentSha = (await this.git(worktreePath, ["rev-parse", "HEAD"])).stdout.trim();
      return await read(treeSha, parentSha, environment);
    } finally {
      await fs.rm(temporaryDirectory, { recursive: true, force: true });
    }
  }

  async createCheckpoint(
    worktreePath: string,
    sessionId: string,
    label: string,
  ): Promise<CheckpointRecord> {
    try {
      return await this.withSnapshot(worktreePath, async (treeSha, parentSha, environment) => {
        // Git timestamps have second precision. Retry snapshots may have the
        // same tree, parent and label, but must keep distinct immutable IDs.
        const id = randomUUID();
        const sha = (
          await this.git(
            worktreePath,
            [
              "commit-tree",
              treeSha,
              "-p",
              parentSha,
              "-m",
              `scrapyard checkpoint: ${label}\n\nCheckpoint-ID: ${id}`,
            ],
            undefined,
            environment,
          )
        ).stdout.trim();
        await this.git(worktreePath, [
          "update-ref",
          `refs/scrapyard/checkpoints/${sessionId}/${id}`,
          sha,
        ]);
        return {
          id,
          sessionId,
          sha,
          parentSha,
          treeSha,
          label,
          eventSeq: null,
          createdAt: Date.now(),
        };
      });
    } catch (error) {
      throw new CheckpointError(
        `could not create checkpoint ${JSON.stringify(label)}: ${errorMessage(error)}`,
      );
    }
  }

  // Rollback restores the pre-task content, never promote the Shadow Git
  // snapshot itself to the session tip. Preserve ignored dependencies.
  async rollbackTask(worktreePath: string, checkpoint: CheckpointRecord) {
    if ((await this.headSha(worktreePath)) !== checkpoint.parentSha)
      throw new CheckpointError("Session HEAD changed during task rollback");
    await this.git(worktreePath, ["read-tree", "--reset", "-u", checkpoint.sha]);
    await this.git(worktreePath, ["clean", "-fd"]);
    await this.git(worktreePath, ["read-tree", "--reset", checkpoint.parentSha]);
    if ((await this.headSha(worktreePath)) !== checkpoint.parentSha)
      throw new CheckpointError("Session HEAD changed during task rollback");
  }

  async restoreCheckpoint(worktreePath: string, checkpointSha: string): Promise<void> {
    try {
      await this.git(worktreePath, ["cat-file", "-e", `${checkpointSha}^{commit}`]);
      await this.git(worktreePath, ["reset", "--hard", checkpointSha]);
      await this.git(worktreePath, ["clean", "-ffdx"]);
    } catch (error) {
      throw new CheckpointError(
        `could not restore checkpoint ${JSON.stringify(checkpointSha)}: ${errorMessage(error)}`,
      );
    }
  }

  async runCommand(
    worktreePath: string,
    argv: string[],
    options: {
      input?: string;
      env?: NodeJS.ProcessEnv;
      timeoutSeconds?: number;
    } = {},
  ): Promise<CommandResult> {
    return runProcess(argv, {
      cwd: worktreePath,
      timeoutSeconds: options.timeoutSeconds ?? this.commandTimeoutSeconds,
      ...(options.input !== undefined ? { input: options.input } : {}),
      ...(options.env ? { env: options.env } : {}),
    });
  }

  // The independently authorized GitHub connector is the only networked runner.
  async runGithub(worktreePath: string, argv: string[]): Promise<CommandResult> {
    if (argv[0] !== "gh" && !(argv[0] === "git" && argv[1] === "push"))
      throw new RepositoryError("Unexpected GitHub operation");
    return runProcess(argv, { cwd: worktreePath, timeoutSeconds: 60, github: true });
  }

  private async git(
    repoPath: string,
    args: string[],
    input?: string,
    environment?: NodeJS.ProcessEnv,
  ): Promise<CommandResult> {
    const result = await runProcess(["git", "-C", repoPath, ...args], {
      cwd: repoPath,
      timeoutSeconds: this.commandTimeoutSeconds,
      ...(input !== undefined ? { input } : {}),
      ...(environment ? { env: environment } : {}),
    });
    if (result.timedOut) {
      throw new RepositoryError(
        `git command timed out after ${this.commandTimeoutSeconds}s: ${args.join(" ")}`,
      );
    }
    if (result.exitCode !== 0) {
      const detail = result.stderr.trim() || result.stdout.trim();
      throw new RepositoryError(
        `git command failed with exit code ${result.exitCode}: ${args.join(" ")}\n${detail}`,
      );
    }
    return result;
  }
}

async function runProcess(
  argv: string[],
  options: {
    cwd: string;
    input?: string;
    env?: NodeJS.ProcessEnv;
    timeoutSeconds: number;
    github?: boolean;
  },
): Promise<CommandResult> {
  const [command, ...args] = argv;
  if (!command) {
    throw new RepositoryError("command cannot be empty");
  }
  try {
    const processOptions = {
      cwd: options.cwd,
      reject: false,
      stripFinalNewline: false,
      timeout: options.timeoutSeconds * 1_000,
      ...(options.input !== undefined ? { input: options.input } : {}),
      ...(options.github
        ? {}
        : { extendEnv: false, env: { ...sanitizedChildEnv(), ...options.env } }),
    } as const;
    const [program, ...argvRest] = options.github
      ? ([command, ...args] as const)
      : offlineCommand(command, args);
    const processResult = await execa(program, argvRest, processOptions);
    return {
      argv,
      exitCode: processResult.exitCode ?? 1,
      stdout: truncate(processResult.stdout),
      stderr: truncate(processResult.stderr),
      timedOut: processResult.timedOut,
    };
  } catch (error) {
    throw new RepositoryError(
      `could not execute ${JSON.stringify(command)}: ${errorMessage(error)}`,
    );
  }
}

function truncate(output: unknown): string {
  const text = typeof output === "string" ? output : String(output ?? "");
  const bytes = Buffer.byteLength(text);
  if (bytes <= MAX_OUTPUT_BYTES) {
    return text;
  }
  return `${Buffer.from(text).subarray(0, MAX_OUTPUT_BYTES).toString()}\n...[truncated]`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
