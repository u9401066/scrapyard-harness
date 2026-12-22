import { promises as fs } from "node:fs";
import type { ToolScope } from "@scrapyard/plugins";
import type {
  GitBlameInput,
  GitBranchDiffInput,
  GitCommitInput,
  GitLandRequest,
  GitLogInput,
  GitShowInput,
} from "@scrapyard/protocol";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import type { CodeHygieneService } from "../code-hygiene/service.js";
import { resolveWorkspacePath } from "../code-search/workspace.js";
import { PolicyViolationError, WorkflowConflictError } from "../errors.js";
import type { EventStore } from "../store/event-store.js";

export type GitCommitEntry = {
  sha: string;
  shortSha: string;
  author: string;
  date: string;
  subject: string;
};

export type GitLandResult = {
  sessionId: string;
  branchName: string;
  commitSha: string;
  filesChanged: number;
};

export class GitWorkflowService {
  constructor(
    private readonly store: EventStore,
    private readonly backend: GitWorktreeBackend,
    private readonly hygiene: CodeHygieneService,
  ) {}

  async log(scope: ToolScope, input: GitLogInput): Promise<GitCommitEntry[]> {
    const worktreePath = this.worktree(scope);
    const argv = [
      "git",
      "log",
      `--max-count=${input.limit}`,
      "--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s",
    ];
    if (input.grep) {
      argv.push(`--grep=${input.grep}`, "-i");
    }
    if (input.path) {
      await resolveWorkspacePath(worktreePath, input.path);
      argv.push("--", input.path);
    }
    const result = await this.backend.runCommand(worktreePath, argv);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr || "git log failed");
    }
    return result.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sha = "", shortSha = "", author = "", date = "", subject = ""] = line.split("\x1f");
        return { sha, shortSha, author, date, subject };
      });
  }

  async show(
    scope: ToolScope,
    input: GitShowInput,
  ): Promise<{ ref: string; output: string; truncated: boolean }> {
    assertSafeGitRef(input.ref);
    const worktreePath = this.worktree(scope);
    const result = await this.backend.runCommand(worktreePath, [
      "git",
      "show",
      "--stat",
      "--patch",
      input.ref,
    ]);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr || `git show ${input.ref} failed`);
    }
    const truncated = result.stdout.length > input.maxChars;
    return {
      ref: input.ref,
      output: truncated
        ? `${result.stdout.slice(0, input.maxChars)}\n...[truncated]`
        : result.stdout,
      truncated,
    };
  }

  async blame(
    scope: ToolScope,
    input: GitBlameInput,
  ): Promise<{ filePath: string; startLine: number; endLine: number; lines: string }> {
    const worktreePath = this.worktree(scope);
    await resolveWorkspacePath(worktreePath, input.filePath);
    if (input.endLine < input.startLine) {
      throw new Error("endLine must be greater than or equal to startLine");
    }
    const boundedEnd = Math.min(input.endLine, input.startLine + 200);
    const result = await this.backend.runCommand(worktreePath, [
      "git",
      "blame",
      "--line-porcelain",
      "-L",
      `${input.startLine},${boundedEnd}`,
      "--",
      input.filePath,
    ]);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr || `git blame failed for ${input.filePath}`);
    }
    return {
      filePath: input.filePath,
      startLine: input.startLine,
      endLine: boundedEnd,
      lines: summarizePorcelainBlame(result.stdout),
    };
  }

  async branchDiff(
    scope: ToolScope,
    input: GitBranchDiffInput,
  ): Promise<{ baseRef: string; diff: string; truncated: boolean }> {
    assertSafeGitRef(input.baseRef);
    const worktreePath = this.worktree(scope);
    const argv = ["git", "diff", ...(input.statOnly ? ["--stat"] : []), input.baseRef];
    const result = await this.backend.runCommand(worktreePath, argv);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr || `git diff ${input.baseRef} failed`);
    }
    const truncated = result.stdout.length > input.maxChars;
    return {
      baseRef: input.baseRef,
      diff: truncated ? `${result.stdout.slice(0, input.maxChars)}\n...[truncated]` : result.stdout,
      truncated,
    };
  }

  async commit(
    scope: ToolScope,
    input: GitCommitInput,
  ): Promise<{ commitSha: string; message: string }> {
    const session = this.store.getSession(scope.sessionId);
    if (session.workflowMode !== "ACT") {
      throw new PolicyViolationError("git.commit requires ACT mode");
    }
    const worktreePath = this.worktree(scope);
    const antiCheat = await this.hygiene.antiCheat(worktreePath);
    if (antiCheat.length > 0) {
      throw new PolicyViolationError(`git.commit blocked by anti-cheat: ${antiCheat.join("; ")}`);
    }
    const sha = await this.backend.commitWorktree(worktreePath, input.message);
    this.store.appendEvent(session.id, scope.agentRunId, "TOOL_RESULT", {
      tool: "git.commit",
      ok: true,
      commitSha: sha,
      message: input.message,
      worktreePath,
    });
    return { commitSha: sha, message: input.message };
  }

  async landSession(sessionId: string, request: GitLandRequest = {}): Promise<GitLandResult> {
    const session = this.store.getSession(sessionId);
    if (session.workflowMode !== "ACT") {
      throw new WorkflowConflictError("landing a session requires ACT mode");
    }
    const branchName = request.branchName ?? `scrapyard/land/${session.id.slice(0, 8)}`;
    if (["main", "master", "HEAD"].includes(branchName) || branchName.startsWith("-")) {
      throw new PolicyViolationError(
        `refusing to land directly onto protected branch ${JSON.stringify(branchName)}`,
      );
    }
    const valid = await this.backend.runCommand(session.repoPath, [
      "git",
      "check-ref-format",
      "--branch",
      branchName,
    ]);
    if (valid.timedOut || valid.exitCode !== 0 || valid.stdout.trim() !== branchName) {
      throw new PolicyViolationError("invalid review branch name");
    }
    const antiCheat = await this.hygiene.antiCheat(session.worktreePath);
    if (antiCheat.length > 0) {
      throw new PolicyViolationError(`landing blocked by anti-cheat: ${antiCheat.join("; ")}`);
    }
    const status = await this.backend.runCommand(session.worktreePath, [
      "git",
      "status",
      "--porcelain",
    ]);
    if (status.exitCode !== 0 || status.timedOut)
      throw new Error("could not inspect session worktree");
    const dirty = status.stdout.trim().length > 0;
    const ref = "refs/heads/" + branchName;
    const lookup = async () => {
      const result = await this.backend.runCommand(session.repoPath, [
        "git",
        "rev-parse",
        "--verify",
        "--quiet",
        ref,
      ]);
      if (!result.timedOut && result.exitCode === 1) return null;
      if (result.timedOut || result.exitCode !== 0)
        throw new Error("could not check review branch");
      return result.stdout.trim();
    };
    // A clean retry at the identical commit is idempotent. Check collisions
    // before making a commit and rely on non-forcing creation for races.
    const prior = await lookup();
    const conflict = () =>
      new WorkflowConflictError("review branch already exists, choose another branch name");
    if (prior && (dirty || prior !== (await this.backend.headSha(session.worktreePath))))
      throw conflict();
    const headSha =
      prior ??
      (dirty
        ? await this.backend.commitWorktree(
            session.worktreePath,
            request.commitMessage ??
              `scrapyard: ${session.plan?.objective.slice(0, 72) ?? session.id.slice(0, 8)}`,
          )
        : await this.backend.headSha(session.worktreePath));
    const stat = await this.backend.runCommand(session.repoPath, [
      "git",
      "diff",
      "--name-only",
      "-z",
      "HEAD",
      headSha,
      "--",
    ]);
    if (stat.exitCode !== 0 || stat.timedOut)
      throw new Error("could not compare the review branch");
    const filesChanged = stat.stdout.split("\0").filter(Boolean).length;
    if (!prior) {
      const created = await this.backend.runCommand(session.repoPath, [
        "git",
        "branch",
        "--no-track",
        "--",
        branchName,
        headSha,
      ]);
      if (created.timedOut || created.exitCode !== 0) {
        if (await lookup()) throw conflict();
        throw new Error("could not create review branch");
      }
    }
    this.store.appendEvent(
      session.id,
      this.store.getOrchestratorRunId(session.id),
      "NODE_ACTIVITY",
      { kind: "session_landed", branchName, commitSha: headSha, filesChanged },
    );
    return {
      sessionId: session.id,
      branchName,
      commitSha: headSha,
      filesChanged,
    };
  }

  async cleanupWorktree(sessionId: string): Promise<{ sessionId: string; removed: boolean }> {
    const session = this.store.getSession(sessionId);
    if (session.status !== "COMPLETED" && session.status !== "FAILED") {
      throw new WorkflowConflictError(
        "only COMPLETED or FAILED sessions can clean up their worktree",
      );
    }
    const exists = await fs
      .stat(session.worktreePath)
      .then(() => true)
      .catch(() => false);
    if (!exists) {
      return { sessionId: session.id, removed: false };
    }
    await this.backend.removeWorktree(session.repoPath, session.worktreePath);
    await this.backend.removeBranch(session.repoPath, sessionBranchName(session.id));
    return { sessionId: session.id, removed: true };
  }

  private worktree(scope: ToolScope): string {
    const run = this.store.getAgentRun(scope.agentRunId);
    return run.worktreePath ?? this.store.getSession(scope.sessionId).worktreePath;
  }
}

export function sessionBranchName(sessionId: string): string {
  return `scrapyard/session/${sessionId}`;
}

function assertSafeGitRef(ref: string): void {
  if (!ref || ref.startsWith("-") || /[\s~^:?*[\]\\]/.test(ref) || ref.includes("..")) {
    throw new PolicyViolationError(`unsafe git ref ${JSON.stringify(ref)}`);
  }
}

function summarizePorcelainBlame(porcelain: string): string {
  const output: string[] = [];
  let sha = "";
  let author = "";
  let lineNo = 0;
  for (const line of porcelain.split("\n")) {
    const header = line.match(/^([0-9a-f]{40})\s+\d+\s+(\d+)/);
    if (header) {
      sha = (header[1] ?? "").slice(0, 8);
      lineNo = Number(header[2] ?? 0);
      continue;
    }
    if (line.startsWith("author ")) {
      author = line.slice("author ".length).trim();
      continue;
    }
    if (line.startsWith("\t")) {
      output.push(`${String(lineNo).padStart(5, " ")} | ${sha} (${author}) | ${line.slice(1)}`);
    }
  }
  return output.join("\n");
}
