import { PLAN_SPEC_JSON_SCHEMA, type PlanSpec, planSpecSchema } from "@scrapyard/protocol";
import { z } from "zod";
import type { ILlamaContextEngine } from "../context/llama.js";
import { ModelError } from "../errors.js";
import type { PlanGeneration, PlanningModel } from "./types.js";

const responseSchema = z
  .object({
    choices: z
      .array(
        z.object({
          message: z.object({
            content: z.string(),
          }),
        }),
      )
      .min(1),
    usage: z
      .object({
        prompt_tokens: z.number().int().nonnegative().optional(),
        completion_tokens: z.number().int().nonnegative().optional(),
        prompt_tokens_details: z
          .object({
            cached_tokens: z.number().int().nonnegative().optional(),
          })
          .optional(),
      })
      .optional(),
  })
  .passthrough();

export const STABLE_PLANNING_SYSTEM_PREFIX = `You are the planning stage of scrapyard-harness.
You are in read-only PLAN mode. Never propose direct execution, shell output, or
secret access. Return one JSON object matching the supplied schema exactly.
Keep the plan small, testable, and limited to the requested objective.`;

export class OpenAICompatiblePlanningModel implements PlanningModel {
  readonly modelId: string;

  constructor(
    private readonly baseUrl: string,
    modelId: string,
    private readonly apiKey: string,
    private readonly timeoutSeconds: number,
    private readonly context?: ILlamaContextEngine,
  ) {
    this.modelId = modelId;
  }

  async generatePlan(objective: string, repositorySummary: string): Promise<PlanGeneration> {
    const userContent = {
      objective,
      repositorySummary,
      requiredJsonSchema: PLAN_SPEC_JSON_SCHEMA,
      responseRequirements: [
        "Return JSON only",
        "Every task must include a deterministic verification step",
        "Do not include commands that require network or credentials",
      ],
    };
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
        },
        signal: AbortSignal.timeout(this.timeoutSeconds * 1_000),
        body: JSON.stringify({
          model: this.modelId,
          temperature: 0.2,
          ...(this.context?.requestFields("orchestrator") ?? {}),
          stream: false,
          messages: [
            { role: "system", content: STABLE_PLANNING_SYSTEM_PREFIX },
            { role: "user", content: JSON.stringify(userContent) },
          ],
        }),
      });
    } catch (error) {
      throw new ModelError(`planning model request failed: ${errorMessage(error)}`);
    }
    if (!response.ok) {
      throw new ModelError(
        `planning model request failed with HTTP ${response.status}: ${await response.text()}`,
      );
    }
    let decoded: unknown;
    try {
      decoded = await response.json();
    } catch (error) {
      throw new ModelError(`planning model returned invalid JSON: ${errorMessage(error)}`);
    }
    const parsed = responseSchema.safeParse(decoded);
    if (!parsed.success) {
      throw new ModelError(`planning model response is invalid: ${parsed.error.message}`);
    }
    let plan: PlanSpec;
    try {
      plan = planSpecSchema.parse(
        JSON.parse(stripFence(parsed.data.choices[0]?.message.content ?? "")),
      );
    } catch (error) {
      throw new ModelError(`planning model returned an invalid PlanSpec: ${errorMessage(error)}`);
    }
    return {
      plan,
      promptTokens: parsed.data.usage?.prompt_tokens ?? 0,
      cachedTokens: parsed.data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      completionTokens: parsed.data.usage?.completion_tokens ?? 0,
    };
  }
}

function stripFence(content: string): string {
  const match = content.match(/^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/);
  return match?.[1]?.trim() ?? content.trim();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
