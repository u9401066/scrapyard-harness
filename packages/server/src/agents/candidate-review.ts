// SPDX-License-Identifier: Apache-2.0
import type { HookRunResult } from "@scrapyard/protocol";
import type { StructuralDiffReport } from "../code-review/structural-diff.js";
import { isSensitiveFile } from "../code-search/workspace.js";
import { unsafe } from "../context/evidence.js";
import type { AgentToolDescriptor } from "../model/types.js";
import type { ToolPolicy } from "../policy.js";

// Only use a complete, bounded edit between two regular-file revisions. Git's
// working diff is normally empty by the time the verifier sees the checkpoint.
export function reviewPatch(diff: string, report: StructuralDiffReport, policy: ToolPolicy) {
  const file = report.files[0]?.file;
  if (
    !file ||
    report.files.length !== 1 ||
    Buffer.byteLength(diff) > 6144 ||
    !/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(file) ||
    isSensitiveFile(file) ||
    policy.evaluatePermission("filesystem.read_file", file).action !== "allow" ||
    policy.evaluatePermission("git.diff", file).action !== "allow" ||
    unsafe(file) ||
    unsafe(diff) ||
    unsafe(diff.replace(/^[-+ ]/gm, "")) ||
    diff.includes("\uFFFD") ||
    !diff.endsWith("\n") ||
    diff.includes("\ndiff --git ")
  )
    return;
  const [header, index, before, after, hunk] = diff.split("\n", 5);
  if (
    header !== `diff --git a/${file} b/${file}` ||
    !/^index [a-f0-9]+\.\.[a-f0-9]+ 100(?:644|755)$/.test(index ?? "") ||
    before !== `--- a/${file}` ||
    after !== `+++ b/${file}` ||
    !/^@@ -[0-9]+(?:,[0-9]+)? \+[0-9]+(?:,[0-9]+)? @@/.test(hunk ?? "")
  )
    return;
  return diff;
}

export function canReviewPatch(tools: readonly AgentToolDescriptor[]) {
  return ["filesystem.read_file", "git.diff"].every((name) =>
    tools.some((t) => t.name === name && t.readOnly),
  );
}

// A project hook may relay the Node test runner's TAP or spec footer. These
// counts are reported by the repository, never a substitute for a verdict.
// Ignore incomplete or conflicting summaries and never copy commands or logs.
function reportedTests(output: string) {
  const footer = output.slice(-1024).replaceAll("\r\n", "\n").trimEnd();
  const match =
    /(?:^|\n)([#ℹ]) tests (\d{1,8})\n\1 suites \d+\n\1 pass (\d{1,8})\n\1 fail (\d{1,8})\n\1 cancelled (\d{1,8})\n\1 skipped (\d{1,8})\n\1 todo (\d{1,8})(?:\n\1 duration_ms [\d.]+)?$/u.exec(
      footer,
    );
  if (!match) return;
  const [, , total, passed, failed, cancelled, skipped, todo] = match;
  if (
    Number(total) !==
    Number(passed) + Number(failed) + Number(cancelled) + Number(skipped) + Number(todo)
  )
    return;
  if (Number(failed) || Number(cancelled))
    throw new Error("Project hook reported unsuccessful tests");
  return {
    total: Number(total),
    passed: Number(passed),
    skipped: Number(skipped),
    todo: Number(todo),
  };
}

// Only final on_stop checks apply to the candidate. A successful hygiene hook
// alone says nothing about a test suite.
export function reviewChecks(hooks: readonly HookRunResult[]) {
  return hooks.map(({ command, matched, result }) => {
    if (matched && (!result || result.exitCode !== 0 || result.timedOut))
      throw new Error("Candidate verification requires successful hooks");
    const kind = command.startsWith("hygiene:") ? "hygiene" : "project";
    const tests =
      kind === "project" && matched && result ? reportedTests(result.stdout) : undefined;
    return {
      kind,
      matched,
      exitCode: matched ? (result?.exitCode ?? null) : null,
      ...(tests ? { reportedTests: tests } : {}),
    };
  });
}
