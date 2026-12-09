import { execa } from "execa";

export type CoChangeResult = {
  target: string;
  commits: number;
  files: { file: string; count: number; ratio: number }[];
};

export async function findCoChangedFiles(
  worktreePath: string,
  target: string,
  maxResults = 10,
): Promise<CoChangeResult> {
  if (!target || target.startsWith("/") || target.split("/").includes("..")) {
    throw new Error("co-change target must be a worktree-relative path");
  }
  const commitResult = await execa(
    "git",
    ["-C", worktreePath, "log", "-500", "--format=%H", "--", target],
    { reject: false, stripFinalNewline: false },
  );
  if (commitResult.exitCode !== 0) {
    throw new Error(commitResult.stderr || `git log exited ${commitResult.exitCode}`);
  }
  const shas = commitResult.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[0-9a-f]{40,64}$/.test(line));
  if (shas.length === 0) {
    return { target, commits: 0, files: [] };
  }
  const changed = await execa(
    "git",
    ["-C", worktreePath, "show", "--name-only", "--format=tformat:__SCRAPYARD_COMMIT__", ...shas],
    { reject: false, stripFinalNewline: false },
  );
  if (changed.exitCode !== 0) {
    throw new Error(changed.stderr || `git show exited ${changed.exitCode}`);
  }
  const commits = changed.stdout
    .split("__SCRAPYARD_COMMIT__")
    .filter((block) => block.split("\n").some((line) => line.trim().length > 0));
  const counts = new Map<string, number>();
  for (const block of commits) {
    const files = [
      ...new Set(
        block
          .split("\n")
          .map((line) => line.trim())
          .filter(
            (line) =>
              line &&
              line !== "__SCRAPYARD_COMMIT__" &&
              line !== target &&
              !line.startsWith(".git/"),
          ),
      ),
    ];
    for (const file of files) {
      counts.set(file, (counts.get(file) ?? 0) + 1);
    }
  }
  const commitCount = commits.length;
  return {
    target,
    commits: commitCount,
    files: [...counts]
      .map(([file, count]) => ({
        file,
        count,
        ratio: commitCount === 0 ? 0 : count / commitCount,
      }))
      .sort((left, right) => right.count - left.count || right.ratio - left.ratio)
      .slice(0, maxResults),
  };
}
