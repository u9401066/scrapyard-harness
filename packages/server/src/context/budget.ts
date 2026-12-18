// SPDX-License-Identifier: Apache-2.0
import type { ContextPolicy } from "@scrapyard/protocol";
import { z } from "zod";

const maxContextWindow = 4_194_304;
export const contextBudgetSchema = z
  .object({
    contextWindow: z.coerce.number().int().min(1024).max(maxContextWindow).optional(),
    reserveTokens: z.coerce.number().int().min(1).max(1_048_576).optional(),
    keepRecentTokens: z.coerce.number().int().nonnegative().max(2_097_152).optional(),
    triggerRatio: z.coerce.number().min(0.3).max(0.95).optional(),
  })
  .strict();
export type ContextOptions = z.infer<typeof contextBudgetSchema>;
export type ContextBudget = {
  contextWindow: number;
  reserveTokens: number;
  keepRecentTokens: number;
  triggerRatio: number;
};
export const defaultContextBudget: ContextBudget = Object.freeze({
  contextWindow: 64000,
  reserveTokens: 8192,
  keepRecentTokens: 4096,
  triggerRatio: 0.75,
});
export function contextBudget(options: ContextOptions = {}): ContextBudget {
  const {
    contextWindow = defaultContextBudget.contextWindow,
    triggerRatio = defaultContextBudget.triggerRatio,
    reserveTokens,
    keepRecentTokens,
  } = contextBudgetSchema.parse(options);
  const reserve =
    reserveTokens ?? Math.min(defaultContextBudget.reserveTokens, Math.floor(contextWindow / 4));
  if (reserve >= contextWindow)
    throw new Error("Context reserve must be smaller than the model window");
  return {
    contextWindow,
    triggerRatio,
    reserveTokens: reserve,
    keepRecentTokens: Math.min(
      keepRecentTokens ?? defaultContextBudget.keepRecentTokens,
      contextWindow - reserve,
    ),
  };
}
export function triggerTokens(budget: ContextBudget) {
  return Math.min(
    budget.contextWindow - budget.reserveTokens,
    Math.floor(budget.contextWindow * budget.triggerRatio),
  );
}
// Estimate for endpoints without a tokenizer. Count non-ASCII separately to
// avoid applying an English-only chars/token ratio to Chinese prompts.
export function estimateTokens(value: unknown): number {
  let text: string;
  try {
    text = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  } catch {
    // Non-JSON evidence cannot safely fit any supported model request.
    // Avoid coercing objects again or silently budgeting them at zero.
    return maxContextWindow + 1;
  }
  let ascii = 0,
    other = 0;
  for (const char of text) {
    if (char.charCodeAt(0) < 128) ascii++;
    else other += char.length;
  }
  return Math.ceil(ascii / 3.5 + other * 1.25);
}

// Per-conversation preferences can lower the trigger but cannot raise the
// configured window or recover reserved response space.
export function policyBudget(
  input: ContextBudget,
  profile: ContextPolicy["profile"],
): ContextBudget {
  if (profile === "balanced") return input;
  const compact = profile === "compact";
  return {
    ...input,
    triggerRatio: compact ? Math.min(0.55, input.triggerRatio) : input.triggerRatio,
    keepRecentTokens: Math.min(
      input.contextWindow - input.reserveTokens,
      Math.floor(input.keepRecentTokens * (compact ? 0.5 : 2)),
    ),
  };
}
