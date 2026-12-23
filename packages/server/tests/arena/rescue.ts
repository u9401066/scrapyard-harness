// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { z } from "zod";
import { limits, outputTotal } from "./bridge.js";
import {
  checkOutput,
  hash,
  outputReceipt,
  outputStats,
  pass,
  retryPlan,
  schedule,
  suite,
  type Trial,
} from "./score.js";

const archiveHash = "a949bffca6a443f29b329930a58bd54da867f897bee2c3268a682ab5a14d753e";
// Public model digest shared by the published Glimmer retry and full recovery matrices.
const glimmer = "dab27dc90635d23b2ed7804cf35db0c683e6cba5700c254a238f7df0cd78c45d";
const hint =
  " Make the smallest correct unified diff. Include only changed lines and minimal context. Avoid whole-file rewrites.";
const variants = ["repeat", "minimal", "glimmer"] as const;
export type RescueArm = (typeof variants)[number];
const rescueSuite = hash(
  JSON.stringify({ archiveHash, glimmer, hint, suite, limits, outputTotal, variants }),
);
const rescueId = "scrapyard-rescue-1";
const fullId = "scrapyard-rescue-full-1";
export const rescueReceipt = outputReceipt.extend({
  experiment: z.enum([rescueId, fullId]),
  rescueSuite: z.literal(rescueSuite),
  source: z.literal(archiveHash),
  variant: z.enum(variants),
  policy: z.literal("fixed"),
});
export function rescuePlan(
  full = false,
  archive = readFileSync(
    new URL("../../../../docs/evidence/arena-inkling-v0.69.0.jsonl", import.meta.url),
    "utf8",
  ),
) {
  if (hash(archive) !== archiveHash) throw Error("Invalid rescue source");
  const { order, original } = retryPlan(
    archive
      .trimEnd()
      .split("\n")
      .map((s) => JSON.parse(s)),
    glimmer,
  );
  const primary = original[0]?.model;
  if (!primary || order.length !== 7 || original.filter(pass).length !== 29)
    throw Error("Invalid rescue cohort");
  const selected = full ? schedule().filter((s) => s.arm === "scrapyard") : order;
  const steps = selected.flatMap(({ seed, task }, i) => {
    const offset = i % variants.length;
    const arms: RescueArm[] = full
      ? ["glimmer"]
      : [...variants.slice(offset), ...variants.slice(0, offset)];
    return arms.map((variant) => ({
      arm: "scrapyard" as const,
      seed,
      variant,
      policy: "fixed" as const,
      task: variant === "minimal" ? { ...task, objective: task.objective + hint } : task,
    }));
  });
  return {
    original,
    primary: full ? glimmer : primary,
    glimmer,
    steps,
    metadata: { experiment: full ? fullId : rescueId, rescueSuite, source: archiveHash },
  };
}
export function checkRescueModels(
  plan: ReturnType<typeof rescuePlan>,
  model: string,
  backup?: string,
) {
  if (
    hash(model) !== plan.primary ||
    (plan.metadata.experiment === rescueId && (!backup || hash(backup) !== glimmer))
  )
    throw Error("Expected exactly the published model identities");
}

const rate = z.number().finite().nonnegative().max(1_000_000);
const rates = z.tuple([rate, rate, rate, rate]);
function cost(rows: Trial[], unit?: [number, number]) {
  if (!unit || rows.some((t) => t.usage.requests !== t.usage.receipts)) return null;
  return (
    rows.reduce((n, t) => n + t.usage.prompt * unit[0] + t.usage.completion * unit[1], 0) /
    1_000_000
  );
}
export function rescueReport(input: unknown[], prices?: number[]) {
  const price = prices ? rates.parse(prices) : undefined;
  const primaryPrice: [number, number] | undefined = price ? [price[0], price[1]] : undefined;
  const secondaryPrice: [number, number] | undefined = price ? [price[2], price[3]] : undefined;
  if (!input.length) throw Error("Incomplete rescue matrix");
  const full = rescueReceipt.parse(input[0]).experiment === fullId;
  const plan = rescuePlan(full);
  if (input.length !== plan.steps.length) throw Error("Incomplete rescue matrix");
  const rows = input.map((item, i) => {
    const row = rescueReceipt.parse(item);
    const expected = plan.steps[i];
    const r = row.trial;
    if (
      !expected ||
      row.experiment !== plan.metadata.experiment ||
      row.variant !== expected.variant ||
      r.model !== (row.variant === "glimmer" ? glimmer : plan.primary) ||
      r.arm !== "scrapyard" ||
      r.seed !== expected.seed ||
      r.task !== expected.task.id
    )
      throw Error("Invalid rescue pairing");
    checkOutput(row);
    if (row.calls.some((c) => c.effective !== limits.output || c.requested !== limits.output))
      throw Error("Invalid rescue allowance");
    return row;
  });
  if (full)
    return [
      {
        variant: "glimmer-full",
        ...outputStats(rows),
        totalCost: cost(
          rows.map((r) => r.trial),
          secondaryPrice,
        ),
      },
    ];
  const base = plan.original;
  const before = base.filter(pass).length;
  const previousTokens = base.reduce((n, t) => n + t.usage.prompt + t.usage.completion, 0);
  const previousMs = base.reduce((n, t) => n + t.ms, 0);
  const previousCost = cost(base, primaryPrice);
  const control = rows.filter((r) => r.variant === "repeat").map((r) => r.trial);
  return variants.map((variant) => {
    const own = rows.filter((r) => r.variant === variant);
    const stats = outputStats(own, control);
    const extraTokens = stats.requests === stats.receipts ? stats.prompt + stats.completion : null;
    const extraCost = cost(
      own.map((r) => r.trial),
      variant === "glimmer" ? secondaryPrice : primaryPrice,
    );
    const recovered = stats.solved;
    return {
      variant,
      before,
      attempts: own.length,
      recovered,
      solved: before + recovered,
      wins: stats.wins,
      losses: stats.losses,
      verified: stats.verified,
      falseCompletion: stats.falseCompletion,
      requests: stats.requests,
      receipts: stats.receipts,
      truncated: stats.truncated,
      transport: stats.transport,
      timeouts: stats.timeouts,
      toolErrors: stats.toolErrors,
      extraTokens,
      extraMs: stats.totalMs,
      extraCost,
      tokensPerRecovered:
        recovered && extraTokens !== null ? Math.round(extraTokens / recovered) : null,
      msPerRecovered: recovered ? Math.round(stats.totalMs / recovered) : null,
      costPerRecovered: recovered && extraCost !== null ? extraCost / recovered : null,
      totalTokens: extraTokens !== null ? previousTokens + extraTokens : null,
      totalMs: previousMs + stats.totalMs,
      totalCost: previousCost !== null && extraCost !== null ? previousCost + extraCost : null,
    };
  });
}
