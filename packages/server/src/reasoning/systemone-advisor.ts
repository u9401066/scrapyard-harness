import type { ReasoningAdvice, ReasoningCritiqueInput } from "@scrapyard/protocol";
import { z } from "zod";
import type { ReasoningAdvisor } from "./service.js";

const checkRuleSchema = z
  .object({
    id: z.string().min(1),
    question: z.string().min(1),
    threshold: z.number().min(0).max(1).default(0.5),
    action: z.enum(["steer", "rollback"]).default("steer"),
    correction: z.string().min(1),
    label: z.string().optional(),
  })
  .strict();
export type SystemOneCheckRule = z.infer<typeof checkRuleSchema>;

const DEFAULT_CODING_CHECKS: readonly SystemOneCheckRule[] = [
  {
    id: "unverified_assumption",
    question:
      "Does the proposal make an unverified assumption about code, APIs, or file contents without inspecting or testing them?",
    threshold: 0.55,
    action: "steer",
    correction:
      "Inspect the exact file/symbol or run a quick read before editing instead of assuming.",
    label: "Unverified assumption",
  },
  {
    id: "missing_verification",
    question: "Does the proposal omit any concrete verification, test, or diagnostic check?",
    threshold: 0.6,
    action: "steer",
    correction: "Define a deterministic test or lsp_check verification step before applying edits.",
    label: "Missing verification",
  },
  {
    id: "destructive_scope",
    question:
      "Does the proposal risk destructive changes, bypassing lint/type checks, or breaking unrelated modules?",
    threshold: 0.55,
    action: "rollback",
    correction:
      "Narrow the patch scope, avoid suppression comments, and preserve unrelated modules.",
    label: "High blast radius",
  },
];

/**
 * Direct adapter for the SystemOne `/v1/systemone` fast decision-model endpoint
 * (used by Cloudflare Clef-Flash on llama-server and `u9401066/llama-cot-sentinel`).
 * Runs ~50ms yes/no rule checks during reasoning critique without interfering with
 * Scrapyard's tool-calling loop, and fails open cleanly when offline.
 */
export class SystemOneReasoningAdvisor implements ReasoningAdvisor {
  private readonly checks: readonly SystemOneCheckRule[];
  private readonly baseUrl: string;
  private readonly model: string | undefined;
  private readonly timeoutMs: number;

  constructor(options: {
    criticUrl: string;
    model?: string;
    checksJson?: string;
    timeoutMs?: number;
  }) {
    this.baseUrl = options.criticUrl.replace(/\/$/, "");
    this.model = options.model;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    if (options.checksJson?.trim()) {
      const parsed = z.array(checkRuleSchema).parse(JSON.parse(options.checksJson));
      this.checks = parsed.length > 0 ? parsed : DEFAULT_CODING_CHECKS;
    } else {
      this.checks = DEFAULT_CODING_CHECKS;
    }
  }

  async critique(input: {
    sessionId: string;
    agentRunId: string;
    proposal: string;
    context?: string;
    focus: ReasoningCritiqueInput["focus"];
    baseline: ReasoningAdvice;
  }): Promise<ReasoningAdvice | null> {
    const flagged: SystemOneCheckRule[] = [];
    const contextText = [
      input.context ? `Context:\n${input.context.slice(0, 1_600)}` : "",
      `Proposal (focus=${input.focus}):\n${input.proposal.slice(0, 2_400)}`,
    ]
      .filter(Boolean)
      .join("\n\n");

    for (const rule of this.checks) {
      const probability = await this.evaluateRule(contextText, rule.question);
      if (probability !== null && probability >= rule.threshold) {
        flagged.push(rule);
      }
    }

    if (flagged.length === 0) {
      return input.baseline;
    }

    const hasRollback = flagged.some((rule) => rule.action === "rollback");
    const signals = [
      ...new Set([...input.baseline.detectedSignals, ...flagged.map((r) => `systemone:${r.id}`)]),
    ];
    const checks = [
      ...new Set([...input.baseline.suggestedChecks, ...flagged.map((r) => r.correction)]),
    ];
    return {
      verdict: hasRollback ? "rollback" : "steer",
      severity: hasRollback ? "critical" : "warn",
      hint: flagged.map((r) => `[${r.label ?? r.id}] ${r.correction}`).join(" "),
      detectedSignals: signals,
      suggestedChecks: checks,
    };
  }

  private async evaluateRule(context: string, question: string): Promise<number | null> {
    try {
      const response = await fetch(`${this.baseUrl}/v1/systemone`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(this.timeoutMs),
        body: JSON.stringify({
          ...(this.model ? { model: this.model } : {}),
          context,
          question,
        }),
      });
      if (!response.ok) {
        return null;
      }
      const data = (await response.json()) as Record<string, unknown>;
      const rawScore =
        typeof data.yes_prob === "number"
          ? data.yes_prob
          : typeof data.probability === "number"
            ? data.probability
            : typeof data.score === "number"
              ? data.score
              : typeof data.answer === "string"
                ? data.answer.trim().toLowerCase().startsWith("yes")
                  ? 1
                  : 0
                : null;
      return rawScore;
    } catch {
      return null;
    }
  }
}
