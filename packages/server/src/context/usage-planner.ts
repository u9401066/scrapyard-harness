// SPDX-License-Identifier: Apache-2.0
import type { ContextWindowPlan } from "@scrapyard/protocol";
import { type ContextBudget, triggerTokens } from "./budget.js";

// Input selection is independent of output feedback. A shorter answer never
// lends reserved space to history or changes the stable prompt prefix.
export function planInputWindow(budget: ContextBudget, softLimit = Infinity) {
  const inputLimit = budget.contextWindow - budget.reserveTokens;
  const effectiveSoftLimit = Number.isFinite(softLimit) ? softLimit : Infinity;
  const trigger = Math.min(triggerTokens(budget), effectiveSoftLimit);
  return {
    inputLimit,
    needsCompaction(estimated: number, lastEstimate = 0, lastActual = 0) {
      return estimated + Math.max(0, lastActual - lastEstimate) >= trigger;
    },
  };
}

type Demand = Omit<ContextWindowPlan, "outputTokens" | "limitedBy">;
type Constraint = {
  name: Exclude<ContextWindowPlan["limitedBy"], "target">;
  allowance: (request: Readonly<Demand>) => number;
};

// Each independent constraint can only reduce the allowance. No rule receives
// messages, tool arguments, a model client or permission to change a policy.
const constraints: readonly Constraint[] = [
  { name: "route", allowance: (p) => p.maxTokens },
  { name: "reserve", allowance: (p) => p.reserveTokens },
  { name: "window", allowance: (p) => p.windowTokens - p.inputTokens },
  { name: "output", allowance: (p) => p.remainingOutputTokens ?? Infinity },
  { name: "session", allowance: (p) => (p.remainingTokens ?? Infinity) - p.inputTokens },
];

export function planOutputWindow(request: Demand): ContextWindowPlan {
  let outputTokens = request.targetTokens;
  let limitedBy: ContextWindowPlan["limitedBy"] = "target";
  for (const rule of constraints) {
    const allowed = Math.max(0, rule.allowance(request));
    if (allowed < outputTokens) {
      outputTokens = allowed;
      limitedBy = rule.name;
    }
  }
  return { ...request, outputTokens, limitedBy };
}
