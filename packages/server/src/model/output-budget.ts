// SPDX-License-Identifier: Apache-2.0
import type { ContextWindowPlan, ModelResponseRejection } from "@scrapyard/protocol";
import { z } from "zod";
import { type ContextOptions, contextBudget } from "../context/budget.js";
import { planOutputWindow } from "../context/usage-planner.js";
import { ContextOverflowError, ModelError } from "../errors.js";
import { reasoningReserve, reasoningShare, type Thinking, thinkingDemand } from "./thinking.js";
import type { ModelMeter, RejectionListener } from "./types.js";

const tokens = z.number().int().positive().max(1_048_576);
export const outputBudgetSchema = z.union([
  z.literal(false),
  z
    .object({
      initialTokens: tokens.optional(),
      maxTokens: tokens.optional(),
      field: z.enum(["max_tokens", "max_completion_tokens"]).optional(),
    })
    .strict()
    .refine(
      ({ initialTokens, maxTokens }) => !initialTokens || !maxTokens || initialTokens <= maxTokens,
      "initialTokens must not exceed maxTokens",
    ),
]);

type Options = z.infer<typeof outputBudgetSchema>;
export function outputPolicy(
  settings: { contextBudget?: ContextOptions | undefined; outputBudget?: Options | undefined } = {},
  profile?: Pick<ContextOptions, "contextWindow" | "reserveTokens"> & {
    outputBudget?: Options | undefined;
  },
) {
  const { contextWindow, reserveTokens } = contextBudget({
    contextWindow: profile?.contextWindow ?? settings.contextBudget?.contextWindow,
    reserveTokens: profile?.reserveTokens ?? settings.contextBudget?.reserveTokens,
  });
  const config = profile?.outputBudget ?? settings.outputBudget ?? {};
  if (config === false) return false;
  return {
    field: config.field ?? "max_tokens",
    initial: config.initialTokens,
    reserve: reserveTokens,
    max: config.maxTokens ?? 8192,
    window: contextWindow,
  };
}

export type OutputHistory = { target?: number; short: number; level?: string; observed?: number };
export type OutputRejection = Extract<ModelResponseRejection, { kind: "output-limit" }>;
export class OutputLimitError extends ModelError {
  override name = "OutputLimitError";
}

export function wasTruncated(body: unknown) {
  if (!body || typeof body !== "object" || !("choices" in body)) return false;
  return Array.isArray(body.choices) && body.choices[0]?.finish_reason === "length";
}

// One decision per generation. Only the numeric target and short-answer streak
// live longer, on the run ledger (never the shared model or prompt).
export class OutputBudget {
  private readonly history: OutputHistory;
  private readonly initial: number;
  private reasoning: number;
  private observed: number | undefined;
  private target: number;
  private current = 0;
  private phase: ContextWindowPlan["phase"] = "act";
  private inputTokens = 0;
  private source: ContextWindowPlan["inputSource"] = "estimate";
  private basis: ContextWindowPlan["basis"];
  private retryPrompt: number | undefined;

  constructor(
    private readonly policy: ReturnType<typeof outputPolicy>,
    private readonly meter?: ModelMeter,
    start = 1024,
    private readonly thinking: Thinking | undefined = meter?.thinking,
    history: OutputHistory = meter?.outputHistory ?? { short: 0 },
  ) {
    this.history = history;
    const key = thinking ? thinking.level + "/" + thinking.boostChars : "";
    if (this.history.level !== key) {
      this.history.level = key;
      this.history.short = 0;
      delete this.history.target;
      delete this.history.observed;
    }
    this.observed = this.history.observed;
    const demand = thinkingDemand(start, thinking, this.observed);
    this.reasoning = demand.reasoning;
    this.initial = policy ? (policy.initial ?? demand.target) : 0;
    this.target = Math.max(this.initial, this.history.target ?? 0);
    this.basis =
      this.target > this.initial ? "history" : policy && policy.initial ? "profile" : "phase";
  }

  private allocation(attempt: number) {
    if (!this.policy) return;
    const remaining = this.meter?.remainingTokens?.();
    return planOutputWindow({
      phase: this.phase,
      attempt,
      basis: this.basis,
      inputTokens: this.inputTokens,
      inputSource: this.source,
      windowTokens: this.policy.window,
      reserveTokens: this.policy.reserve,
      maxTokens: this.policy.max,
      targetTokens: this.target,
      ...(remaining === undefined ? {} : { remainingTokens: Math.max(0, remaining) }),
    });
  }

  fields(estimate = 0, phase: ContextWindowPlan["phase"] = "act", attempt = 1, llama = false) {
    if (!this.policy) return {};
    this.phase = phase;
    const tokenized = this.meter?.promptMeter?.tokenized ?? 0;
    this.inputTokens = Math.max(
      estimate,
      this.meter?.promptMeter?.estimated ?? 0,
      tokenized,
      this.retryPrompt ?? 0,
    );
    this.source =
      this.retryPrompt === this.inputTokens
        ? "provider"
        : tokenized > 0 && tokenized === this.inputTokens
          ? "tokenizer"
          : "estimate";
    this.retryPrompt = undefined;
    const plan = this.allocation(attempt);
    if (!plan) return {};
    if (this.thinking) {
      const reasoningTokens = reasoningShare(plan.outputTokens, this.reasoning);
      plan.thinking = {
        level: this.thinking.level,
        ...(llama && plan.outputTokens > 0 ? { requestedCap: "llama-cpp" as const } : {}),
        reasoningTokens,
        answerTokens: plan.outputTokens - reasoningTokens,
        ...(this.observed === undefined ? {} : { observedTokens: this.observed }),
      };
    }
    this.meter?.recordPlan?.(plan);
    this.current = plan.outputTokens;
    if (!this.current) {
      if (plan.limitedBy === "session") {
        this.meter?.beforeRequest(this.inputTokens);
        throw new OutputLimitError("No session allowance remains for a response");
      }
      throw new ContextOverflowError("The input leaves no room in the model context window");
    }
    return {
      [this.policy.field]: this.current,
      ...(llama && plan.thinking ? { reasoning_budget_tokens: plan.thinking.reasoningTokens } : {}),
    };
  }

  observe(usage?: {
    completion_tokens?: number | undefined;
    completion_tokens_details?: { reasoning_tokens?: number | null | undefined } | null | undefined;
  }) {
    if (!this.policy || !this.thinking || this.thinking.level === "off") return;
    const measured = usage?.completion_tokens_details?.reasoning_tokens;
    if (
      measured == null ||
      !Number.isSafeInteger(measured) ||
      measured < 0 ||
      measured > Math.min(this.current, usage?.completion_tokens ?? 0)
    ) {
      delete this.history.observed;
      this.observed = undefined;
    } else {
      this.history.observed = this.observed = measured;
    }
    this.reasoning = reasoningReserve(this.thinking, this.observed);
  }

  // The caller has already charged this response. Reuse the exact same input,
  // allowing space for the full prompt again even if the provider cached it.
  truncated(
    usage:
      | { prompt_tokens?: number | undefined; completion_tokens?: number | undefined }
      | undefined,
    attempt: number,
    limit: number,
    onRejected?: RejectionListener,
  ) {
    const remaining = this.meter?.remainingTokens?.();
    const prompt = usage?.prompt_tokens;
    const measured = prompt !== undefined && usage?.completion_tokens !== undefined;
    this.retryPrompt = prompt;
    this.inputTokens = Math.max(this.inputTokens, prompt ?? 0);
    this.target = this.current * 2;
    this.basis = "length";
    const next =
      this.policy && attempt < limit && (remaining === undefined || measured)
        ? (this.allocation(attempt + 1)?.outputTokens ?? 0)
        : 0;
    const rejection: OutputRejection = {
      kind: "output-limit",
      attempt,
      limit,
      outputTokens: this.current || null,
      nextOutputTokens: next > this.current ? next : null,
    };
    if (onRejected) onRejected(rejection);
    else this.meter?.recordOutputLimit?.(rejection);
    if (next <= this.current) {
      this.meter?.beforeRequest();
      throw new OutputLimitError("Model output truncated and no larger safe retry is available");
    }
    this.history.short = 0;
  }

  accepted(completionTokens?: number) {
    if (!this.policy || (this.history.target === undefined && this.current <= this.initial)) return;
    const short =
      completionTokens !== undefined &&
      completionTokens > 0 &&
      completionTokens <= this.current / 4;
    this.history.short = short ? this.history.short + 1 : 0;
    if (this.history.short >= 2) {
      this.current = Math.max(this.initial, Math.ceil(this.current / 2));
      this.history.short = 0;
    }
    this.history.target = this.current;
  }
}
