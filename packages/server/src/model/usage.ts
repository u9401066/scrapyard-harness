// SPDX-License-Identifier: Apache-2.0
import {
  type AgentRole,
  type ContextMeter,
  type ContextWindowPlan,
  contextWindowPlanSchema,
  type ModelResponseRejection,
} from "@scrapyard/protocol";
import { z } from "zod";
import { reviewUsage } from "../context/report.js";
import { WorkflowConflictError } from "../errors.js";
import type { EventStore } from "../store/event-store.js";
import type { OutputHistory, OutputRejection } from "./output-budget.js";
import { readThinking } from "./thinking.js";
import type { ModelMeter, ModelUsage } from "./types.js";

export const providerUsage = z.object({
  prompt_tokens: z.number().int().nonnegative().optional(),
  completion_tokens: z.number().int().nonnegative().optional(),
  completion_tokens_details: z
    .object({ reasoning_tokens: z.number().int().nonnegative().nullish() })
    .nullish()
    .catch(undefined),
  prompt_tokens_details: z
    .object({ cached_tokens: z.number().int().nonnegative().optional() })
    .nullish(),
});
const reported = z.object({ usage: providerUsage.nullish() });

// Usage is independent of the answer envelope. A malformed answer can still cost tokens.
export function chargeResponse(body: unknown, meter?: ModelMeter) {
  const result = reported.safeParse(body);
  if (!result.success || !result.data.usage) return;
  const usage = result.data.usage;
  meter?.charge({
    promptTokens: usage.prompt_tokens ?? 0,
    completionTokens: usage.completion_tokens ?? 0,
    cachedTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
  });
  return usage;
}

// Keep one ledger per run. The provider can reject a step after consuming tokens.
// Persist before parsing tool arguments or starting another role, including repairs.
export class RunUsage implements ModelMeter {
  readonly total = { promptTokens: 0, cachedTokens: 0, completionTokens: 0 };
  private samples = 0;
  constructor(
    private readonly store: EventStore,
    private readonly sessionId: string,
    private readonly runId: string,
    private readonly limit?: number,
    // Side questions share the spend ceiling, never the project event stream.
    private readonly surface: "main" | "side" = "main",
  ) {}

  spent() {
    const row = this.store.database
      .prepare(
        "SELECT COALESCE(SUM(prompt_tokens+completion_tokens),0) used FROM agent_runs WHERE session_id=?",
      )
      .get(this.sessionId);
    return (
      Number(row?.used ?? 0) + Number(reviewUsage(this.store, this.sessionId)?.chargedTokens ?? 0)
    );
  }

  get thinking() {
    return readThinking(this.store, this.sessionId);
  }
  readonly outputHistory: OutputHistory = { short: 0 };
  outputTokensUsed() {
    return this.store.getAgentRun(this.runId).completionTokens;
  }
  remainingTokens() {
    return this.limit === undefined ? undefined : this.limit - this.spent();
  }
  promptMeter: ContextMeter | undefined;
  recordPlan(plan: ContextWindowPlan) {
    if (this.surface === "side") return;
    this.store.appendEvent(
      this.sessionId,
      this.runId,
      "CONTEXT_USAGE_PLANNED",
      contextWindowPlanSchema.parse(plan),
    );
  }
  recordOutputLimit(rejection: OutputRejection) {
    this.recordRejection("orchestrator", rejection);
  }
  recordRejection(role: AgentRole, rejection: ModelResponseRejection) {
    if (this.surface === "side") return;
    const { kind, attempt, limit } = rejection;
    this.store.appendEvent(this.sessionId, this.runId, "MODEL_RESPONSE_REJECTED", {
      role,
      kind,
      attempt,
      limit,
      ...(rejection.kind === "invalid-response" && rejection.reason === "text-tool"
        ? { reason: "text-tool" }
        : {}),
      ...(rejection.kind === "output-limit" || rejection.kind === "stream-incomplete"
        ? {
            outputTokens: rejection.outputTokens,
            nextOutputTokens: rejection.nextOutputTokens,
            ...(rejection.action ? { action: rejection.action } : {}),
          }
        : {}),
    });
  }

  beforeRequest(inputTokens = 0) {
    if (this.limit === undefined) return;
    const usedTokens = this.spent();
    if (usedTokens + inputTokens < this.limit) return;
    if (this.surface === "main")
      this.store.appendEvent(this.sessionId, this.runId, "BUDGET_EXCEEDED", {
        usedTokens,
        maxTokensPerSession: this.limit,
        ...(inputTokens ? { inputTokens } : {}),
      });
    throw new WorkflowConflictError(
      inputTokens && usedTokens < this.limit
        ? `session token budget exceeded (${usedTokens} used + ${inputTokens} input leaves no response space within ${this.limit} tokens)`
        : `session token budget exceeded (${usedTokens}/${this.limit} tokens)`,
    );
  }

  charge(usage: ModelUsage) {
    this.store.addRunUsage(this.runId, usage);
    this.samples++;
    this.total.promptTokens += usage.promptTokens;
    this.total.cachedTokens += usage.cachedTokens;
    this.total.completionTokens += usage.completionTokens;
  }

  // Models with no per-response reporting expose only the completed step totals.
  async measure<T extends ModelUsage>(call: () => Promise<T>) {
    this.beforeRequest();
    const start = this.samples;
    const result = await call();
    if (this.samples === start) this.charge(result);
    return result;
  }
}
