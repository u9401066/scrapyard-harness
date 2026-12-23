// SPDX-License-Identifier: Apache-2.0
// Offline replay only. This module never imports a model, tool executor or transport.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";

export const matrixArms = ["baseline", "A", "B", "AB"] as const;
export type MatrixArm = (typeof matrixArms)[number];
const samples = ["import", "batch"] as const;
const seeds = [641, 859] as const;
export const matrixSchedule = seeds.flatMap((seed, round) =>
  samples.flatMap((task, i) =>
    // Each arm occupies each position once. Each ordered transition occurs once.
    [0, 1, 3, 2].map((j) => ({ task, seed, arm: matrixArms[(j + 2 * round + i) % 4]! })),
  ),
);
export const matrixRename =
  "重構 calc.ts，把匯出的函式 quoteFee 重新命名為 computeFee，同時更新所有引用。保留原有格式、字串及同名但不同作用域的符號。使用工具直接完成修改，成功後簡短答覆。";

const names = ["filesystem.read_file", "apply_patch", "lsp_refactor", "ast_rewrite"] as const;
const tool = z.enum(names);
export function matrixTools(arm: MatrixArm) {
  return names.filter((_, i) => i < 2 || arm === "AB" || (i === 2 ? arm === "A" : arm === "B"));
}

const count = z.int().nonnegative();
const event = z.strictObject({
  name: tool,
  status: z.enum(["read", "preview", "applied", "noop", "denied", "rejected", "error"]),
});
const row = z.strictObject({
  version: z.literal("tools-v1"),
  run: z.uuid(),
  task: z.enum(samples),
  arm: z.enum(matrixArms),
  seed: z.union([z.literal(641), z.literal(859)]),
  tools: z.array(tool).min(2).max(4),
  actions: z.array(event).max(256),
  steps: count.min(1).max(6),
  requests: count.max(8),
  receipts: z
    .array(
      z.strictObject({
        prompt: count,
        completion: count,
        truncated: z.boolean(),
        rejected: z.boolean(),
      }),
    )
    .max(8),
  unsupported: count,
  ms: count,
  final: z.boolean(),
  failure: z
    .enum([
      "timeout",
      "requests",
      "steps",
      "empty-response",
      "unknown-tool",
      "invalid-step",
      "model-or-kernel",
    ])
    .nullable(),
  exact: z.boolean(),
  outside: z.boolean(),
  diagnostics: count,
});

export type MatrixTrial = z.infer<typeof row>;
export type MatrixAction = MatrixTrial["actions"][number];

// Publish only bounded labels and counts, never raw model or tool content.
export function matrixTrial(input: unknown): MatrixTrial {
  const result = row.safeParse(input);
  if (!result.success) throw Error("Invalid tool matrix receipt");
  const r = result.data;
  const expected = matrixTools(r.arm);
  if (
    r.final !== (r.failure === null) ||
    r.receipts.length > r.requests ||
    (r.final && !r.requests) ||
    r.tools.length !== expected.length ||
    !expected.every((name) => r.tools.includes(name)) ||
    r.actions.some(
      ({ name, status }) =>
        !r.tools.includes(name) ||
        (status === "read" && name !== "filesystem.read_file") ||
        (status === "preview" && name !== "ast_rewrite") ||
        (name === "filesystem.read_file" && !["read", "denied", "error"].includes(status)),
    )
  )
    throw Error("Inconsistent tool matrix receipt");
  return r;
}

function measure(r: MatrixTrial) {
  const applied = r.actions.filter((a) => a.status === "applied");
  const denied = r.actions.filter((a) => a.status === "denied").length;
  const rejected = r.actions.filter((a) => a.status === "rejected").length;
  const errors = r.actions.filter((a) => a.status === "error").length;
  const rejectedResponses = r.receipts.filter((a) => a.rejected).length;
  const truncated = r.receipts.filter((a) => a.truncated).length;
  const strict =
    r.exact &&
    r.final &&
    !r.outside &&
    !r.diagnostics &&
    !denied &&
    !r.unsupported &&
    applied.length > 0;
  const tokens = r.receipts.reduce((n, item) => n + item.prompt + item.completion, 0);
  const adopted = (name: MatrixAction["name"]) => applied.some((a) => a.name === name);
  return {
    ...r,
    strict,
    denied,
    rejected,
    errors,
    rejectedResponses,
    truncated,
    tokens,
    completeUsage: r.requests > 0 && r.requests === r.receipts.length,
    lsp: adopted("lsp_refactor"),
    ast: adopted("ast_rewrite"),
    advanced: adopted("lsp_refactor") || adopted("ast_rewrite"),
  };
}

type Measured = ReturnType<typeof measure>;
function summary(rows: Measured[], all: Measured[]) {
  const sum = (fn: (r: Measured) => number) => rows.reduce((n, r) => n + fn(r), 0);
  const strict = sum((r) => +r.strict);
  const tokens = sum((r) => r.tokens);
  const latencies = rows.map((r) => r.ms).sort((a, b) => a - b);
  const pairs = rows.map((r) => {
    const base = all.find((b) => b.arm === "baseline" && r.task === b.task && r.seed === b.seed)!;
    return Number(r.strict) - Number(base.strict);
  });
  return {
    arm: rows[0]!.arm,
    runs: rows.length,
    exact: sum((r) => +r.exact),
    strict,
    gains: pairs.filter((n) => n > 0).length,
    regressions: pairs.filter((n) => n < 0).length,
    adopted: sum((r) => +r.advanced),
    lsp: sum((r) => +r.lsp),
    ast: sum((r) => +r.ast),
    previews: sum((r) => r.actions.filter((a) => a.status === "preview").length),
    denied: sum((r) => r.denied),
    unsupported: sum((r) => r.unsupported),
    rejected: sum((r) => r.rejected),
    rejectedResponses: sum((r) => r.rejectedResponses),
    errors: sum((r) => r.errors),
    truncated: sum((r) => r.truncated),
    requests: sum((r) => r.requests),
    receipts: sum((r) => r.receipts.length),
    tokens,
    tokensPerSuccess:
      strict && rows.every((r) => r.completeUsage) ? Math.round(tokens / strict) : null,
    p95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1]!,
  };
}
function compare(rows: Measured[]) {
  const arms = matrixArms.map((arm) =>
    summary(
      rows.filter((r) => r.arm === arm),
      rows,
    ),
  );
  const baseline = arms[0]!;
  const candidates = arms
    .slice(1)
    .filter(
      (r) =>
        r.strict === r.runs &&
        r.adopted > 0 &&
        !r.regressions &&
        !r.denied &&
        !r.unsupported &&
        !r.errors &&
        !r.rejected &&
        !r.rejectedResponses &&
        !r.truncated &&
        r.tokensPerSuccess !== null &&
        r.p95Ms <= baseline.p95Ms &&
        (r.gains > 0 ||
          (baseline.tokensPerSuccess !== null && r.tokensPerSuccess < baseline.tokensPerSuccess)),
    )
    .sort((a, b) => a.tokens - b.tokens || a.p95Ms - b.p95Ms);
  const recommendation = !rows.every((r) => r.completeUsage)
    ? "incomplete-usage"
    : (candidates[0]?.arm ?? (baseline.strict === baseline.runs ? "keep-baseline" : "investigate"));
  return { arms, recommendation };
}
export function scoreMatrix(text: string) {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length !== matrixSchedule.length) throw Error("Expected all 16 tool matrix trials");
  const rows = lines.map((line, i) => {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw Error("Invalid tool matrix JSON");
    }
    const r = matrixTrial(raw),
      wanted = matrixSchedule[i]!;
    if (wanted.seed !== r.seed || wanted.task !== r.task || wanted.arm !== r.arm)
      throw Error("Missing, duplicated or reordered tool matrix trial");
    return measure(r);
  });
  if (new Set(rows.map((r) => r.run)).size !== 1) throw Error("Mixed tool matrix runs");
  return {
    overall: compare(rows),
    import: compare(rows.filter((r) => r.task === "import")),
    batch: compare(rows.filter((r) => r.task === "batch")),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(scoreMatrix(readFileSync(0, "utf8")), null, 2));
