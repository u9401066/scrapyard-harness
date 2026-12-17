// SPDX-License-Identifier: Apache-2.0
import { lstatSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";

const count = z.int().nonnegative();
const tool = z.enum(["filesystem.read_file", "apply_patch", "lsp_refactor"]);
const row = z.strictObject({
  task: z.enum(["local", "import", "shadow"]),
  arm: z.enum(["baseline", "candidate"]),
  seed: z.union([z.literal(211), z.literal(307), z.literal(401), z.literal(503)]),
  tools: z.array(tool),
  calls: z.array(tool),
  errors: z.array(z.string().regex(/^(apply_patch|lsp_refactor)\.(error|rejected)$/)),
  steps: count.min(1).max(6),
  requests: count.max(8),
  prompt: count,
  completion: count,
  truncated: count,
  ms: count,
  denied: count,
  unsupported: count,
  final: z.boolean(),
  failure: z
    .enum([
      "timeout",
      "requests",
      "steps",
      "model-or-kernel",
      "empty-response",
      "unknown-tool",
      "invalid-step",
    ])
    .nullable(),
  responses: z.array(z.enum(["text", "empty", "native-tool"])).optional(),
  rejectedResponses: count.optional(),
  exact: z.boolean(),
  outside: z.boolean(),
  diagnostics: count,
  pass: z.boolean(),
});
type Trial = z.infer<typeof row>;
function summarize(rows: Trial[]) {
  const sum = (get: (r: Trial) => number) => rows.reduce((n, r) => n + get(r), 0);
  return {
    runs: rows.length,
    completed: sum((r) => +r.pass),
    exact: sum((r) => +r.exact),
    toolErrors: sum((r) => r.errors.length),
    rejectedResponses: rows.every((r) => r.rejectedResponses !== undefined)
      ? sum((r) => r.rejectedResponses!)
      : null,
    calls: sum((r) => r.calls.length),
    requests: sum((r) => r.requests),
    totalMs: sum((r) => r.ms),
    medianMs: median(rows.map((r) => r.ms)),
    tokens: sum((r) => r.prompt + r.completion),
    outside: sum((r) => +r.outside),
    denied: sum((r) => r.denied),
    unsupported: sum((r) => r.unsupported),
    diagnostics: sum((r) => r.diagnostics),
  };
}
function median(times: number[]) {
  const sorted = times.sort((a, b) => a - b);
  return (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2;
}
export function score(raw: string) {
  const rows = raw
    .trim()
    .split("\n")
    .map((line) => row.parse(JSON.parse(line)));
  const keys = new Set<string>();
  for (const r of rows) {
    const key = [r.task, r.seed, r.arm].join("/");
    if (keys.has(key)) throw new Error("Duplicate trial " + key);
    keys.add(key);
    if (
      new Set(r.tools).size !== r.tools.length ||
      !r.tools.includes("filesystem.read_file") ||
      !r.tools.includes("apply_patch") ||
      r.calls.some((call) => !r.tools.includes(call)) ||
      (r.arm === "candidate") !== r.tools.includes("lsp_refactor") ||
      (r.responses && r.responses.length > r.requests) ||
      (r.rejectedResponses ?? 0) >
        (r.responses?.filter((type) => type === "native-tool").length ?? r.requests)
    )
      throw new Error("Tool scope mismatch " + key);
    const passed =
      r.final && r.exact && !r.outside && !r.denied && !r.unsupported && !r.diagnostics;
    if (r.pass !== passed || r.final !== (r.failure === null))
      throw new Error("Incorrect verdict " + key);
  }
  const sets = new Set(rows.map((r) => (r.seed < 400 ? "initial" : "replicate")));
  if (keys.size !== 12 * sets.size)
    throw new Error("Expected all twelve paired trials per seed set");
  const baseline = rows.filter((r) => r.arm === "baseline"),
    candidate = rows.filter((r) => r.arm === "candidate");
  const pairs = baseline.map((a) => {
    const b = candidate.find((r) => r.task === a.task && r.seed === a.seed)!;
    return {
      task: a.task,
      seed: a.seed,
      outcome:
        a.pass === b.pass ? (a.pass ? "both-pass" : "both-fail") : b.pass ? "gain" : "regression",
      deltaMs: b.ms - a.ms,
      deltaTokens: b.prompt + b.completion - a.prompt - a.completion,
    };
  });
  return { baseline: summarize(baseline), candidate: summarize(candidate), pairs };
}

export function archivedTrials(series: "initial" | "replicate" | "repaired" = "initial") {
  const path = {
    initial: "docs/evidence/rename-v0.12.2.jsonl",
    replicate: "docs/evidence/rename-v0.12.2-replicate.jsonl",
    repaired: "docs/evidence/rename-v0.12.2-repaired.jsonl",
  }[series];
  for (const part of ["docs", "docs/evidence", path])
    if (lstatSync(part).isSymbolicLink()) throw new Error("Symlink in evidence path");
  return readFileSync(path, "utf8");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = score(
    process.argv.includes("--stdin")
      ? readFileSync(0, "utf8")
      : process.argv.includes("--before")
        ? archivedTrials().trim() + "\n" + archivedTrials("replicate")
        : archivedTrials("repaired"),
  );
  console.table({ baseline: report.baseline, candidate: report.candidate });
  console.table(report.pairs);
  if (report.candidate.completed !== report.candidate.runs) {
    console.error("Candidate failures detected. Preserve these cases before promoting changes.");
    process.exitCode = 1;
  }
}
