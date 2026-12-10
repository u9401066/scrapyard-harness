import type { ToolScope } from "@scrapyard/plugins";
import type {
  ReasoningAdvice,
  ReasoningCheckpointInput,
  ReasoningCritiqueInput,
} from "@scrapyard/protocol";
import type { DeltaBus } from "../http/delta-bus.js";
import type { EventStore } from "../store/event-store.js";

export type ReasoningLiveInspection = {
  action: "continue" | "steer" | "abort_reasoning";
  advice?: ReasoningAdvice;
};

export interface ReasoningAdvisor {
  critique(input: {
    sessionId: string;
    agentRunId: string;
    proposal: string;
    context?: string;
    focus: ReasoningCritiqueInput["focus"];
    baseline: ReasoningAdvice;
  }): Promise<ReasoningAdvice | null>;
}

const OSCILLATION_PATTERN =
  /\b(wait,?\s+actually|on second thought|let me reconsider|hold on|actually,?\s+wait|maybe not|let's backtrack)\b/gi;

/**
 * Reasoning-stage assistance service (powers `scrapyard-reasoning-assist` plugin):
 * - watches live `reasoning_content` / `<think>` streams for runaway budget,
 *   n-gram repetition loops, and thrashing/oscillation in local 26B models
 * - records structured `reasoning.checkpoint` hypotheses across context compactions
 * - runs deterministic + optional external Sentinel Model `reasoning.critique`
 */
export class ReasoningAssistService {
  private readonly maxReasoningChars: number;
  private readonly advisor: ReasoningAdvisor | undefined;

  constructor(
    private readonly store: EventStore,
    private readonly deltaBus: DeltaBus,
    options: { maxReasoningChars?: number; advisor?: ReasoningAdvisor } = {},
  ) {
    this.maxReasoningChars = options.maxReasoningChars ?? 12_000;
    this.advisor = options.advisor;
  }

  /**
   * Zero-latency watchdog called while reasoning deltas stream in.
   * Detects circular thinking, thrashing, or runaway token burn and returns
   * an actionable intervention (`steer` or `abort_reasoning`).
   */
  inspectLiveReasoning(
    sessionId: string,
    agentRunId: string,
    accumulatedReasoning: string,
    maxReasoningCharsOverride?: number,
  ): ReasoningLiveInspection {
    const budget = maxReasoningCharsOverride ?? this.maxReasoningChars;
    const signals: string[] = [];
    if (budget > 0 && accumulatedReasoning.length >= budget) {
      signals.push(`reasoning_budget_exceeded:${accumulatedReasoning.length}`);
    }
    const repeatedPhrase = detectRepeatedWindow(accumulatedReasoning);
    if (repeatedPhrase) {
      signals.push("circular_reasoning_loop");
    }
    const oscillations = accumulatedReasoning.match(OSCILLATION_PATTERN)?.length ?? 0;
    if (oscillations >= 4) {
      signals.push(`reasoning_oscillation:${oscillations}`);
    }
    if (signals.length === 0) {
      return { action: "continue" };
    }

    const shouldAbort =
      (budget > 0 && accumulatedReasoning.length >= budget) || Boolean(repeatedPhrase);
    const advice: ReasoningAdvice = {
      verdict: shouldAbort ? "rollback" : "steer",
      severity: shouldAbort ? "critical" : "warn",
      hint: shouldAbort
        ? "Reasoning stream hit a circular loop or budget ceiling. Stop inner monologue and run a concrete read/search/test tool or commit a minimal patch now."
        : "Detected repeated backtracking in reasoning. State one explicit hypothesis with `reasoning.checkpoint` and verify it via a tool call.",
      detectedSignals: signals,
      suggestedChecks: [
        "Run a targeted file read or test instead of speculating",
        "Keep the next action limited to one verifiable change",
      ],
    };

    this.store.appendEvent(sessionId, agentRunId, "REASONING_ASSISTED", {
      stage: "live_stream",
      action: shouldAbort ? "abort_reasoning" : "steer",
      reasoningChars: accumulatedReasoning.length,
      advice,
    });
    this.deltaBus.publish({
      sessionId,
      agentRunId,
      kind: "reasoning.assist",
      chunk: advice.hint,
      meta: { verdict: advice.verdict, severity: advice.severity, signals },
      timestamp: Date.now(),
    });
    return {
      action: shouldAbort ? "abort_reasoning" : "steer",
      advice,
    };
  }

  checkpoint(
    scope: ToolScope,
    input: ReasoningCheckpointInput,
  ): {
    recorded: true;
    hypothesis: string;
    evidenceCount: number;
    assumptionsCount: number;
    nextCheck: string;
  } {
    this.store.appendEvent(scope.sessionId, scope.agentRunId, "REASONING_CHECKPOINT", {
      hypothesis: input.hypothesis,
      evidence: input.evidence,
      assumptions: input.assumptions,
      nextCheck: input.nextCheck,
    });
    this.deltaBus.publish({
      sessionId: scope.sessionId,
      agentRunId: scope.agentRunId,
      kind: "reasoning.assist",
      chunk: `Checkpoint: ${input.hypothesis} -> Next: ${input.nextCheck}`,
      meta: {
        kind: "checkpoint",
        evidenceCount: input.evidence.length,
        assumptionsCount: input.assumptions.length,
      },
      timestamp: Date.now(),
    });
    return {
      recorded: true,
      hypothesis: input.hypothesis,
      evidenceCount: input.evidence.length,
      assumptionsCount: input.assumptions.length,
      nextCheck: input.nextCheck,
    };
  }

  async critique(scope: ToolScope, input: ReasoningCritiqueInput): Promise<ReasoningAdvice> {
    const baseline = deterministicCritique(input);
    let advice = baseline;
    if (this.advisor) {
      try {
        const external = await this.advisor.critique({
          sessionId: scope.sessionId,
          agentRunId: scope.agentRunId,
          proposal: input.proposal,
          ...(input.context ? { context: input.context } : {}),
          focus: input.focus,
          baseline,
        });
        if (external) {
          advice = external;
        }
      } catch {
        // Fall back to deterministic critique if external sentinel advisor is unreachable.
      }
    }

    this.store.appendEvent(scope.sessionId, scope.agentRunId, "REASONING_ASSISTED", {
      stage: "critique",
      focus: input.focus,
      advice,
    });
    this.deltaBus.publish({
      sessionId: scope.sessionId,
      agentRunId: scope.agentRunId,
      kind: "reasoning.assist",
      chunk: `[${advice.verdict}] ${advice.hint}`,
      meta: { verdict: advice.verdict, severity: advice.severity, signals: advice.detectedSignals },
      timestamp: Date.now(),
    });
    return advice;
  }
}

function detectRepeatedWindow(text: string): string | null {
  if (text.length < 180) {
    return null;
  }
  const normalized = text.replace(/\s+/g, " ").trim();
  const windowSize = 48;
  const counts = new Map<string, number>();
  for (let index = 0; index <= normalized.length - windowSize; index += 16) {
    const slice = normalized.slice(index, index + windowSize);
    const next = (counts.get(slice) ?? 0) + 1;
    if (next >= 3) {
      return slice;
    }
    counts.set(slice, next);
  }
  return null;
}

function deterministicCritique(input: ReasoningCritiqueInput): ReasoningAdvice {
  const combined = `${input.proposal}\n${input.context ?? ""}`;
  const signals: string[] = [];
  const checks: string[] = [];

  if (!/\b(test|spec|verify|assert|check|vitest|pytest|jest)\b/i.test(combined)) {
    signals.push("missing_verification_plan");
    checks.push("Specify a concrete test or verification command before editing");
  }
  if (/\b(probably|maybe|assume|guessing|might work|not sure)\b/i.test(input.proposal)) {
    signals.push("unverified_assumption");
    checks.push("Inspect the referenced symbol/file directly before applying a patch");
  }
  if (/\b(rewrite|replace all|delete all|refactor everything|drop table)\b/i.test(input.proposal)) {
    signals.push("broad_blast_radius");
    checks.push("Scope the change to the minimum required files or ask via GoalOptionSet");
  }
  if (/\b(ts-ignore|ts-expect-error|eslint-disable|biome-ignore|--no-verify)\b/i.test(combined)) {
    signals.push("hygiene_suppression_risk");
    checks.push("Remove suppression comments and fix the underlying type/lint root cause");
  }

  if (signals.includes("hygiene_suppression_risk") || signals.includes("broad_blast_radius")) {
    return {
      verdict: "rollback",
      severity: "critical",
      hint: "Proposal carries high blast-radius or hygiene-bypass risk. Narrow the scope and resolve root causes before mutating files.",
      detectedSignals: signals,
      suggestedChecks: checks,
    };
  }
  if (signals.length > 0) {
    return {
      verdict: "steer",
      severity: "warn",
      hint: "Tighten assumptions and define a concrete verification check before implementing.",
      detectedSignals: signals,
      suggestedChecks: checks,
    };
  }
  return {
    verdict: "proceed",
    severity: "info",
    hint: "Proposal is scoped and includes verification intent. Proceed with minimal patch and check diagnostics.",
    detectedSignals: [],
    suggestedChecks: ["Run targeted tests immediately after apply_patch"],
  };
}
