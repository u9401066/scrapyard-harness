// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

// Only public vocabulary and counts cross the reporting boundary. A trial
// approval is distinct from promotion and from transfer to another task.
export const tacticSchema = z.enum([
  "inspect",
  "contract",
  "audit",
  "bindings",
  "symbol",
  "references",
  "tests",
  "boundary",
  "scope",
  "format",
]);
export type RefinementTactic = z.infer<typeof tacticSchema>;
export const trialSummarySchema = z.strictObject({
  phase: z.enum(["reference", "invariant", "domain", "compose"]),
  lane: z.int().min(0).max(2),
  tactics: z.array(tacticSchema).max(9),
  outcome: z.enum([
    "approved",
    "verifier-rejected",
    "no-edit",
    "execution-error",
    "diagnostics",
    "hook",
    "budget",
    "cancelled",
  ]),
  tokens: z.int().nonnegative(),
  failures: z.int().nonnegative(),
  ms: z.int().nonnegative(),
});
export const comparisonSchema = z.enum([
  "new-pass",
  "fewer-failures",
  "more-failures",
  "lower-cost",
  "different-edit",
  "no-gain",
]);
export type Comparison = z.infer<typeof comparisonSchema>;
export const refinementReportSchema = z
  .strictObject({
    mode: z.enum(["sequential", "parallel"]),
    k: z.int().min(1).max(3),
    trials: z.array(trialSummarySchema).min(1).max(12),
    comparison: comparisonSchema.nullable(),
    selectedLane: z.int().min(0).max(2).nullable(),
    supported: z.array(tacticSchema).max(9),
  })
  .refine(({ trials, k, selectedLane, supported, comparison }) => {
    const lanes = new Set(trials.map((t) => t.phase + "." + t.lane));
    if (lanes.size !== trials.length || trials.some((t) => t.lane >= k)) return false;
    if (selectedLane === null) return !supported.length && comparison === null;
    const chosen = trials.find(
      (t) => t.phase === "compose" && t.lane === selectedLane && t.outcome === "approved",
    );
    return (
      trials.length === k * 4 && !!chosen && supported.every((t) => chosen.tactics.includes(t))
    );
  });
export type RefinementReport = z.infer<typeof refinementReportSchema>;
