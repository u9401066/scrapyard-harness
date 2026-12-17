import { randomUUID } from "node:crypto";
import { PLAN_SPEC_JSON_SCHEMA, type PlanSpec, planSpecSchema } from "@scrapyard/protocol";
import { z } from "zod";
import type { ILlamaContextEngine } from "../context/llama.js";
import { ModelError } from "../errors.js";
import type { PlanGeneration, PlanningModel } from "./types.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
    const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
      { role: "system", content: STABLE_PLANNING_SYSTEM_PREFIX },
      { role: "user", content: JSON.stringify(userContent) },
    ];
    let totalPromptTokens = 0;
    let totalCachedTokens = 0;
    let totalCompletionTokens = 0;
    let lastError = "invalid PlanSpec";

    for (let attempt = 0; attempt <= MAX_REPAIR_ATTEMPTS; attempt += 1) {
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
            messages,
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
      totalPromptTokens += parsed.data.usage?.prompt_tokens ?? 0;
      totalCachedTokens += parsed.data.usage?.prompt_tokens_details?.cached_tokens ?? 0;
      totalCompletionTokens += parsed.data.usage?.completion_tokens ?? 0;

      const rawContent = parsed.data.choices[0]?.message.content ?? "";
      try {
        const json = extractJsonObject(rawContent);
        const plan: PlanSpec = planSpecSchema.parse(normalizePlanCandidate(json));
        return {
          plan,
          promptTokens: totalPromptTokens,
          cachedTokens: totalCachedTokens,
          completionTokens: totalCompletionTokens,
        };
      } catch (error) {
        lastError = errorMessage(error);
        if (attempt === MAX_REPAIR_ATTEMPTS) {
          break;
        }
        messages.push({ role: "assistant", content: rawContent });
        messages.push({
          role: "user",
          content: `Your JSON failed PlanSpec validation (${lastError}). Return only a valid JSON object with fields objective, summary, and tasks (each with id, title, verification, optional dependencies).`,
        });
      }
    }

    throw new ModelError(`planning model returned an invalid PlanSpec: ${lastError}`);
  }
}

function normalizePlanCandidate(candidate: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(candidate.tasks)) {
    return candidate;
  }
  const idMap = new Map<string, string>();
  const rawTasks = candidate.tasks.filter(isRecord);
  for (const task of rawTasks) {
    const rawId = typeof task.id === "string" ? task.id : "";
    const normalizedId = UUID_PATTERN.test(rawId) ? rawId : randomUUID();
    if (rawId) {
      idMap.set(rawId, normalizedId);
    }
    task.id = normalizedId;
  }
  const tasks = rawTasks.map((task) => ({
    id: task.id,
    title: task.title,
    verification: task.verification,
  }));
  return {
    objective: candidate.objective,
    summary: candidate.summary,
    tasks,
  };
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
