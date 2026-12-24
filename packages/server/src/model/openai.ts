import { PLAN_SPEC_JSON_SCHEMA } from "@scrapyard/protocol";
import { z } from "zod";
import { estimateTokens } from "../context/budget.js";
import { correctionWriter } from "../context/input-refinement.js";
import type { ILlamaContextEngine } from "../context/llama.js";
import { ModelError } from "../errors.js";
import { remapGeneration } from "../workflow/plan.js";
import { completionWasCut, OutputBudget, outputPolicy } from "./output-budget.js";
import { fetchCompletion } from "./retry-after.js";
import { thinkingFields } from "./thinking.js";
import type { ModelMeter, PlanGeneration, PlanningModel } from "./types.js";
import { chargeResponse, providerUsage } from "./usage.js";

const MAX_REPAIR_ATTEMPTS = 2;

const responseSchema = z
  .object({
    choices: z
      .array(
        z.object({
          message: z.object({
            content: z.string().nullable().optional(),
          }),
        }),
      )
      .min(1),
    usage: providerUsage.optional(),
  })
  .passthrough();

export const STABLE_PLANNING_SYSTEM_PREFIX = `You are the planning stage of scrapyard-harness.
You are in read-only PLAN mode. Never propose direct execution, shell output, or
secret access. Return one JSON object matching the supplied schema exactly.
The repository summary was produced on the execution server from the session worktree.
Use that inventory as the source for file names. Describe future checks. Only the
execution server can run them. Do not inspect an inference host or report imagined results.
For a single code change, use one implementation task with the tests in its verification field.
Keep the plan small, testable, and limited to the requested objective.`;

export class OpenAICompatiblePlanningModel implements PlanningModel {
  readonly modelId: string;

  constructor(
    private readonly baseUrl: string,
    modelId: string,
    private readonly apiKey: string,
    private readonly timeoutSeconds: number,
    private readonly context?: ILlamaContextEngine,
    private readonly output: ReturnType<typeof outputPolicy> = outputPolicy(),
  ) {
    this.modelId = modelId;
  }

  async generatePlan(
    objective: string,
    repositorySummary: string,
    meter?: ModelMeter,
    signal?: AbortSignal,
  ): Promise<PlanGeneration> {
    const userContent = {
      objective,
      repositorySummary,
      requiredJsonSchema: {
        ...PLAN_SPEC_JSON_SCHEMA,
        properties: {
          ...PLAN_SPEC_JSON_SCHEMA.properties,
          tasks: {
            ...PLAN_SPEC_JSON_SCHEMA.properties.tasks,
            items: {
              ...PLAN_SPEC_JSON_SCHEMA.properties.tasks.items,
              properties: {
                ...PLAN_SPEC_JSON_SCHEMA.properties.tasks.items.properties,
                milestones: {
                  type: "array",
                  minItems: 1,
                  maxItems: 8,
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["title", "verification"],
                    properties: {
                      title: PLAN_SPEC_JSON_SCHEMA.properties.tasks.items.properties.title,
                      verification:
                        PLAN_SPEC_JSON_SCHEMA.properties.tasks.items.properties.verification,
                    },
                  },
                },
                guidance: {
                  type: "array",
                  minItems: 1,
                  maxItems: 4,
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["audience", "text"],
                    properties: {
                      audience: { enum: ["all", "explorer", "coder", "verifier"] },
                      text: { type: "string", minLength: 1, maxLength: 800 },
                    },
                  },
                },
              },
            },
          },
        },
      },
      responseRequirements: [
        "Return JSON only",
        "Optionally attach a guidance array of up to four task-local notes addressed to future roles. Include only concise, actionable constraints. No secrets, approvals or tool requests.",
        "Every task must include a deterministic verification step",
        "For long work, optionally put 1-8 earlier, independently verifiable edits in milestones. The enclosing task is ONLY the final remaining edit. Its title and verification must exclude earlier edits and their other files. Put the overall goal only in objective and summary. Give each step its own target and exact expected behavior. For overlapping multi-file work use separate tasks with dependencies instead. Shared guidance applies to all steps. Limit expanded plans to 100 tasks. Human approval required.",
        "For dependent work list prerequisite task IDs in dependencies. Use a directed acyclic graph. Array order is not a dependency.",
        "Do not include commands that require network or credentials",
      ],
    };
    const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
      { role: "system", content: STABLE_PLANNING_SYSTEM_PREFIX },
      { role: "user", content: JSON.stringify(userContent) },
    ];
    const correct = correctionWriter(messages);
    let totalPromptTokens = 0;
    let totalCachedTokens = 0;
    let totalCompletionTokens = 0;
    let lastError = "invalid PlanSpec";
    const thinking = meter?.thinking;
    const budget = new OutputBudget(this.output, meter, 2048, thinking);

    for (let attempt = 0; attempt <= MAX_REPAIR_ATTEMPTS; attempt += 1) {
      const fields = budget.fields(
        estimateTokens(messages) + 64,
        "plan",
        attempt + 1,
        Boolean(this.context),
      );
      let response: Response;
      try {
        response = await fetchCompletion(
          `${this.baseUrl.replace(/\/$/, "")}/chat/completions`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${this.apiKey}`,
              "content-type": "application/json",
            },
            signal: AbortSignal.any([
              AbortSignal.timeout(this.timeoutSeconds * 1_000),
              ...(signal ? [signal] : []),
            ]),
            body: JSON.stringify({
              model: this.modelId,
              temperature: 0.2,
              ...(this.context?.requestFields("orchestrator") ?? {}),
              ...thinkingFields(thinking, Boolean(this.context)),
              ...fields,
              stream: false,
              messages,
            }),
          },
          meter,
        );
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
      const usage = chargeResponse(decoded, meter);
      totalPromptTokens += usage?.prompt_tokens ?? 0;
      totalCachedTokens += usage?.prompt_tokens_details?.cached_tokens ?? 0;
      totalCompletionTokens += usage?.completion_tokens ?? 0;
      budget.observe(usage);
      if (completionWasCut(decoded)) {
        budget.truncated(usage, attempt + 1, MAX_REPAIR_ATTEMPTS + 1);
        continue;
      }
      const parsed = responseSchema.safeParse(decoded);
      if (!parsed.success) {
        throw new ModelError(`planning model response is invalid: ${parsed.error.message}`);
      }

      const rawContent = parsed.data.choices[0]?.message.content ?? "";
      try {
        const json = extractJsonObject(rawContent);
        const { plan, guidance } = remapGeneration(json);
        return {
          plan,
          guidance,
          promptTokens: totalPromptTokens,
          cachedTokens: totalCachedTokens,
          completionTokens: totalCompletionTokens,
        };
      } catch (error) {
        lastError = errorMessage(error);
        if (attempt === MAX_REPAIR_ATTEMPTS) {
          break;
        }
        correct(
          { role: "assistant", content: rawContent },
          {
            role: "user",
            content: `Your JSON failed PlanSpec validation (${lastError}). Return only a valid JSON object with fields objective, summary, and tasks (each with id, title, verification, optional dependencies).`,
          },
        );
      }
    }

    throw new ModelError(`planning model returned an invalid PlanSpec: ${lastError}`);
  }
}

function extractJsonObject(content: string): Record<string, unknown> {
  const candidates = [stripFence(content)];
  const firstBrace = content.indexOf("{");
  const lastBrace = content.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(content.slice(firstBrace, lastBrace + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      // Try next candidate.
    }
  }
  throw new Error("no JSON object found in planning response");
}

function stripFence(content: string): string {
  const match = content.match(/^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/);
  return match?.[1]?.trim() ?? content.trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
