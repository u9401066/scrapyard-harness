import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import type { StructuralDiffService } from "../code-review/structural-diff.js";

export type WorkingStateProjection = {
  changedFiles: string[];
  diffStat: string;
  structuralSummary: {
    added: number;
    deleted: number;
    modified: number;
    moved: number;
    renamed: number;
    formattingOnlyFiles: number;
  } | null;
  recentFailures: string[];
  steering: string[];
  rendered: string;
};

/**
 * Deterministically projects the current ground-truth workspace state from Git
 * and structural AST diffs without relying on lossy LLM prose summarization.
 */
export async function projectWorkingState(
  worktreePath: string,
  backend: GitWorktreeBackend,
  structuralDiff: StructuralDiffService | null,
  options: {
    baseSha?: string;
    taskTitle: string;
    verification?: string | null;
    recentFailures?: readonly string[];
    steering?: readonly string[];
  },
): Promise<WorkingStateProjection> {
  const status = await backend.runCommand(worktreePath, ["git", "status", "--porcelain"]);
  if (status.exitCode !== 0) throw new Error("Cannot inspect working tree for context projection");
  const changedFiles = status.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => line.slice(3).trim());

  const diffStatResult = await backend.runCommand(
    worktreePath,
    options.baseSha
      ? ["git", "diff", "--stat", options.baseSha]
      : ["git", "diff", "--stat", "HEAD"],
  );
  if (diffStatResult.exitCode !== 0) throw new Error("Cannot inspect diff for context projection");
  const diffStat = diffStatResult.stdout.trim().slice(0, 2_000);

  let structuralSummary: WorkingStateProjection["structuralSummary"] = null;
  if (structuralDiff && options.baseSha && changedFiles.length > 0) {
    try {
      const head = await backend.headSha(worktreePath);
      if (head !== options.baseSha) {
        const report = await structuralDiff.compareWorktree(worktreePath, options.baseSha, head);
        structuralSummary = report.summary;
      }
    } catch (cause) {
      throw new Error("Cannot compare structural changes for context projection", { cause });
    }
  }

  const recentFailures = (options.recentFailures ?? []).slice(-6);
  const steering = [...(options.steering ?? [])];

  const lines: string[] = [
    `[Deterministic Working State Projection]`,
    `Task: ${options.taskTitle}`,
  ];
  if (options.verification) {
    lines.push(`Verification: ${options.verification}`);
  }
  lines.push(
    changedFiles.length > 0
      ? `Modified files (${changedFiles.length}): ${changedFiles.slice(0, 25).join(", ")}`
      : "Modified files: none",
  );
  if (structuralSummary) {
    lines.push(
      `AST delta: +${structuralSummary.added} added, ~${structuralSummary.modified} modified, -${structuralSummary.deleted} deleted, ->${structuralSummary.renamed} renamed`,
    );
  }
  if (diffStat) {
    lines.push(`Diff stat:\n${diffStat}`);
  }
  if (recentFailures.length > 0) {
    lines.push(`Unresolved failures:\n${recentFailures.map((item) => `- ${item}`).join("\n")}`);
  }
  if (steering.length > 0) {
    lines.push(`Active user steering:\n${steering.map((item) => `- ${item}`).join("\n")}`);
  }

  return {
    changedFiles,
    diffStat,
    structuralSummary,
    recentFailures,
    steering,
    rendered: lines.join("\n"),
  };
}
