// SPDX-License-Identifier: Apache-2.0
import type { ContextWindowPlan, ModelResponseRejection } from "@scrapyard/protocol";
import { z } from "zod";
import { type ContextOptions, contextBudget } from "../context/budget.js";
import { planOutputWindow } from "../context/usage-planner.js";
import { ContextOverflowError, ModelError } from "../errors.js";
import {
  answerNow,
  reasoningReserve,
  reasoningShare,
  type Thinking,
  thinkingDemand,
} from "./thinking.js";
import type { ModelMeter, RejectionListener } from "./types.js";

const tokens = z.number().int().positive().max(1_048_576);
export const outputBudgetSchema = z.union([
  z.literal(false),
  z
    .object({
      initialTokens: tokens.optional(),
      maxTokens: tokens.optional(),
      agentRunTokens: tokens.optional(),
      editRecovery: z.enum(["on-length", "at-cap"]).optional(),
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
    agentRunTokens: config.agentRunTokens,
    editRecovery: config.editRecovery ?? "on-length",
    field: config.field ?? "max_tokens",
    initial: config.initialTokens,
    reserve: reserveTokens,
    max: config.maxTokens ?? 8192,
    window: contextWindow,
  };
}

export type OutputHistory = { target?: number; short: number; level?: string; observed?: number };
export type OutputRejection = Extract<
  ModelResponseRejection,
  { kind: "output-limit" | "stream-incomplete" }
>;
export class OutputLimitError extends ModelError {
  override name = "OutputLimitError";
}

// Some non-streaming providers omit finish_reason entirely. A declared
// unfinished or rejected response, however, can never authorize a step.
export function completionWasCut(body: unknown) {
  if (!body || typeof body !== "object") return false;
  if ("error" in body && body.error != null) throw new ModelError("Provider rejected the response");
  const first = "choices" in body && Array.isArray(body.choices) ? body.choices[0] : undefined;
  if (!first || typeof first !== "object" || !("finish_reason" in first)) return false;
  if (first.finish_reason === "length") return true;
  if (first.finish_reason !== "stop" && first.finish_reason !== "tool_calls")
    throw new ModelError("Model returned no usable completion");
  return false;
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
  private narrowed = false;
  private beforeEdit = false;
  private previousCut?: { requested: number; used: number | undefined };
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

  private get runLimit() {
    if (!this.policy || this.phase === "chat" || this.phase === "plan") return undefined;
    return this.policy.agentRunTokens;
  }

  private allocation(attempt: number) {
    if (!this.policy) return;
    const remaining = this.meter?.remainingTokens?.();
    const total = this.runLimit;
    let output: number | undefined;
    if (total !== undefined) {
      const spent = this.meter?.outputTokensUsed?.();
      if (spent === undefined || !Number.isSafeInteger(spent) || spent < 0)
        throw new OutputLimitError("Agent output quota requires a run ledger");
      const delivery = this.beforeEdit ? Math.min(1024, Math.floor(total / 8)) : 0;
      output = total - spent - delivery;
    }
    return planOutputWindow({
      ...(output === undefined ? {} : { remainingOutputTokens: Math.max(0, output) }),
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

  fields(
    estimate = 0,
    phase: ContextWindowPlan["phase"] = "act",
    attempt = 1,
    llama = false,
    beforeEdit = phase === "edit",
  ) {
    if (!this.policy) return {};
    this.phase = phase;
    this.beforeEdit = beforeEdit;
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
    const thinking = this.narrowed ? answerNow : this.thinking;
    if (thinking) {
      const reasoningTokens = this.narrowed ? 0 : reasoningShare(plan.outputTokens, this.reasoning);
      plan.thinking = {
        level: thinking.level,
        ...(llama && plan.outputTokens > 0 ? { requestedCap: "llama-cpp" as const } : {}),
        reasoningTokens,
        answerTokens: plan.outputTokens - reasoningTokens,
        ...(this.observed === undefined ? {} : { observedTokens: this.observed }),
      };
    }
    this.meter?.recordPlan?.(plan);
    this.current = plan.outputTokens;
    if (!this.current) {
      if (plan.limitedBy === "output")
        throw new OutputLimitError("No output allowance remains for this step");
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
    if (this.narrowed || !this.policy || !this.thinking || this.thinking.level === "off") return;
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

  // No fragment is replayed. Re-sending the whole prompt requires fresh
  // allowance and, for metered sessions, a receipt for the previous request.
  interrupted(
    usage:
      | { prompt_tokens?: number | undefined; completion_tokens?: number | undefined }
      | undefined,
    attempt: number,
    onRejected?: RejectionListener,
  ) {
    const nextAttempt = attempt + 1;
    this.retryPrompt = usage?.prompt_tokens;
    this.inputTokens = Math.max(this.inputTokens, this.retryPrompt ?? 0);
    const canCharge =
      (this.meter?.remainingTokens?.() === undefined && this.runLimit === undefined) ||
      (usage?.prompt_tokens !== undefined && usage.completion_tokens !== undefined);
    const next =
      attempt === 1 && canCharge ? this.allocation(nextAttempt)?.outputTokens : undefined;
    const rejection: OutputRejection = {
      kind: "stream-incomplete",
      attempt,
      limit: Math.max(attempt, 2),
      outputTokens: this.current || null,
      nextOutputTokens: next || null,
      action: next ? "restart" : "stop",
    };
    if (onRejected) onRejected(rejection);
    else this.meter?.recordOutputLimit?.(rejection);
    if (!next) throw new OutputLimitError("Incomplete model stream. No safe restart is available");
  }

  // The caller has charged this response. Account for the entire next request,
  // allowing space for the full prompt again even if the provider cached it.
  truncated(
    usage:
      | { prompt_tokens?: number | undefined; completion_tokens?: number | undefined }
      | undefined,
    attempt: number,
    limit: number,
    onRejected?: RejectionListener,
    narrowExtraTokens?: number,
  ) {
    const remaining = this.meter?.remainingTokens?.();
    const prompt = usage?.prompt_tokens;
    const measured = prompt !== undefined && usage?.completion_tokens !== undefined;
    this.retryPrompt = prompt;
    this.inputTokens = Math.max(this.inputTokens, prompt ?? 0);
    this.target = this.current * 2;
    this.basis = "length";
    const used = usage?.completion_tokens;
    const clamped =
      used !== undefined &&
      used > 0 &&
      used < this.current &&
      this.previousCut?.used === used &&
      this.previousCut.requested < this.current;
    this.previousCut = { requested: this.current, used };
    const metered = remaining !== undefined || this.runLimit !== undefined;
    const canRetry = this.policy && attempt < limit && (!metered || measured);
    let next = canRetry && !clamped ? (this.allocation(attempt + 1)?.outputTokens ?? 0) : 0;
    if (next <= this.current) next = 0;
    // A full replay can use all remaining quota before a single edit.
    // Under the default policy, make the first eligible retry smaller in
    // scope even if the output window can grow at the same time.
    if (
      canRetry &&
      narrowExtraTokens &&
      !this.narrowed &&
      (!next || (this.policy && this.policy.editRecovery === "on-length"))
    ) {
      const previousInput = this.inputTokens;
      this.inputTokens += narrowExtraTokens;
      this.target = clamped ? used : next || this.current;
      const available = this.allocation(attempt + 1)?.outputTokens ?? 0;
      if (available >= 128) {
        this.narrowed = true;
        this.retryPrompt = this.inputTokens;
        next = available;
      } else {
        this.inputTokens = previousInput;
      }
    }
    const rejection: OutputRejection = {
      kind: "output-limit",
      attempt,
      limit,
      outputTokens: this.current || null,
      nextOutputTokens: next || null,
      ...(next && this.narrowed ? { action: "narrow" as const } : {}),
    };
    if (onRejected) onRejected(rejection);
    else this.meter?.recordOutputLimit?.(rejection);
    if (!next) {
      this.meter?.beforeRequest();
      throw new OutputLimitError("Model output truncated and no larger safe retry is available");
    }
    this.history.short = 0;
    return this.narrowed ? "narrow" : "grow";
  }

  requireReceipt(completionTokens?: number) {
    if (
      this.runLimit !== undefined &&
      (completionTokens === undefined || completionTokens > this.current)
    )
      throw new OutputLimitError("Missing or inconsistent completion usage for a limited run");
  }

  accepted(completionTokens?: number) {
    if (
      this.narrowed ||
      !this.policy ||
      (this.history.target === undefined && this.current <= this.initial)
    )
      return;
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
