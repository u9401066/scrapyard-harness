// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { Case, Submission } from "./cases.js";
import { grade } from "./sandbox.js";
import {
  checkOutput,
  hash,
  outputReceipt,
  outputStats,
  pass,
  report,
  schedule,
  trialSchema,
} from "./score.js";

// Grader-only probes. Never modify the original cases, prompts, or suite fingerprint.
const hidden = {
  dedent: [
    ["    a  \n \n  b \n", "  a  \n\nb \n"],
    ["\n\n x\n   y  \n  ", "\n\nx\n  y  \n"],
  ],
  escapes: [
    ["\\,,\\,x,,", [",", ",x", "", ""]],
    ["z\\\\\\,a,\\b\\", ["z\\,a", "b\\"]],
  ],
  revision: [
    [
      ["k=", "=one", "x=a=b", "k=v", "=two", "x="],
      ["=two", "x=a=b", "k=v"],
    ],
    [
      ["2=x", "1=y", "2=z", "no equals", "1=", "3=="],
      ["2=z", "1=y", "3=="],
    ],
  ],
} satisfies Record<string, Case["checks"]>;
export const hiddenSuite = hash(JSON.stringify(hidden));
export function hiddenCases(task: Case): Case[] {
  const checks: Case["checks"] = Object.hasOwn(hidden, task.id)
    ? hidden[task.id as keyof typeof hidden]
    : [];
  return checks.map((check, i) => ({ ...task, id: `${task.id}-${i + 1}`, checks: [check] }));
}
export function recoverySchedule() {
  return schedule()
    .filter((e) => e.arm === "scrapyard")
    .map((e) => ({ ...e, policy: "adaptive" as const }));
}
export const recoveryReceipt = outputReceipt.extend({
  experiment: z.literal("scrapyard-recovery-1"),
  policy: z.literal("adaptive"),
  hiddenSuite: z.literal(hiddenSuite),
  hidden: z.array(z.strictObject({ id: z.string(), grade: trialSchema.shape.grade })).max(2),
});

export function checkRecoveryAllocation(calls: z.infer<typeof recoveryReceipt>["calls"]) {
  if (calls.some((c) => c.requested !== c.effective)) throw Error("Invalid recovery allocation");
}

export async function gradeHidden(task: Case, files: Submission | undefined, outside: boolean) {
  return Promise.all(
    hiddenCases(task).map(async (c) => ({
      id: c.id,
      grade: !files ? "missing" : outside ? "scope" : await grade(c, files),
    })),
  );
}
function recoveryRows(input: unknown[]) {
  const order = recoverySchedule();
  if (input.length !== order.length) throw Error("Incomplete recovery matrix");
  const rows = input.map((v, i) => {
    const row = recoveryReceipt.parse(v);
    const expected = order[i];
    const r = row.trial;
    if (
      !expected ||
      r.arm !== "scrapyard" ||
      r.seed !== expected.seed ||
      r.task !== expected.task.id
    )
      throw Error("Invalid recovery pairing");
    checkOutput(row);
    checkRecoveryAllocation(row.calls);
    const extra = hiddenCases(expected.task);
    if (
      row.hidden.length !== extra.length ||
      row.hidden.some(
        (h, j) =>
          h.id !== extra[j]?.id ||
          (h.grade === "scope") !== r.outside ||
          (h.grade === "missing") !== (r.grade === "missing") ||
          (h.grade !== "runtime" &&
            r.grade !== "runtime" &&
            (h.grade === "compile") !== (r.grade === "compile")) ||
          (!r.changed && h.grade === "pass"),
      )
    )
      throw Error("Invalid hidden grade");
    return row;
  });
  if (new Set(rows.map((r) => r.trial.model)).size !== 1) throw Error("Mixed model identities");
  return rows;
}

export function recoveryReport(input: unknown[]) {
  const rows = recoveryRows(input);
  const checks = rows.flatMap((r) => r.hidden);
  const observed = rows.filter((r) => r.hidden.length);
  return {
    ...outputStats(rows),
    hiddenChecks: checks.length,
    hiddenPassed: checks.filter((h) => h.grade === "pass").length,
    hiddenTasks: observed.length,
    hiddenVerified: observed.filter((r) => r.hidden.every((h) => h.grade === "pass")).length,
    solvedWithHidden: rows.filter((r) => pass(r.trial) && r.hidden.every((h) => h.grade === "pass"))
      .length,
  };
}

// Match only the original 52 checks against the pinned historical run. The six
// extra checks have no historical counterpart and stay out of these rows.
export function inklingComparison(input: unknown[], archive: string) {
  if (hash(archive) !== "a949bffca6a443f29b329930a58bd54da867f897bee2c3268a682ab5a14d753e")
    throw Error("Invalid historical archive");
  const all = archive
    .trimEnd()
    .split("\n")
    .map((line) => trialSchema.parse(JSON.parse(line)));
  report(all);
  const historical = all.filter((row) => row.arm === "scrapyard");
  const rows = recoveryRows(input);
  if (rows[0]?.trial.model !== historical[0]?.model) return undefined;
  return rows.map(({ trial }, i) => {
    const before = historical[i];
    if (!before || trial.task !== before.task || trial.seed !== before.seed)
      throw Error("Invalid historical pairing");
    const metered = [before, trial].every((r) => r.usage.requests === r.usage.receipts);
    return {
      task: trial.task,
      seed: trial.seed,
      before: pass(before),
      after: pass(trial),
      beforeGrade: before.grade,
      afterGrade: trial.grade,
      requestDelta: trial.usage.requests - before.usage.requests,
      completionDelta: metered ? trial.usage.completion - before.usage.completion : null,
      promptDelta: metered ? trial.usage.prompt - before.usage.prompt : null,
      elapsedDeltaMs: trial.ms - before.ms,
    };
  });
}
