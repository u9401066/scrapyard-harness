import type { KernelTurn } from "@scrapyard/kernel";
import { type AgentDefinition, type KernelStep, kernelStepSchema } from "@scrapyard/protocol";
import { z } from "zod";
import type { ILlamaContextEngine } from "../context/llama.js";
import { ModelError } from "../errors.js";
import type { AgentModel, AgentStepGeneration, AgentToolDescriptor } from "./types.js";

const responseSchema = z
  .object({
    choices: z
      .array(
        z.object({
          message: z.object({ content: z.string() }),
        }),
      )
      .min(1),
    usage: z
      .object({
        prompt_tokens: z.number().int().nonnegative().optional(),
        completion_tokens: z.number().int().nonnegative().optional(),
        prompt_tokens_details: z
          .object({ cached_tokens: z.number().int().nonnegative().optional() })
          .optional(),
      })
      .optional(),
  })
  .passthrough();

const STABLE_AGENT_PREFIX = `You are an isolated scrapyard-harness subagent.
Return one JSON object only. If a task is incomplete, return a tool step; otherwise
return a final step. Never assume access beyond the listed scoped tools.`;

export class OpenAICompatibleAgentModel implements AgentModel {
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

  async step(
    definition: AgentDefinition,
    turn: KernelTurn,
    tools: readonly AgentToolDescriptor[],
  ): Promise<AgentStepGeneration> {
    const request = {
      model: this.modelId,
      temperature: definition.role === "verifier" ? 0 : 0.15,
      ...(this.context?.requestFields(definition.role, turn.agentRunId) ?? {}),
      stream: false,
      messages: [
        {
          role: "system",
          content: `${STABLE_AGENT_PREFIX}\n\n${definition.systemPrompt}`,
        },
        {
          role: "user",
          content: JSON.stringify({
            agent: definition.name,
            role: definition.role,
            objective: turn.objective,
            observations: turn.observations,
            artifacts: turn.artifacts,
            tools,
            requiredResponseShape: {
              type: "tool",
              call: {
                id: "uuid",
                name: "tool-name",
                group: "tool-group",
                arguments: {},
              },
            },
            alternativeResponseShape: {
              type: "final",
              content: "text",
              artifact: {},
            },
          }),
        },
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
        body: JSON.stringify(request),
      });
    } catch (error) {
      throw new ModelError(`agent model request failed: ${errorMessage(error)}`);
    }
    if (!response.ok) {
      throw new ModelError(
        `agent model request failed with HTTP ${response.status}: ${await response.text()}`,
      );
    }
    const payload = responseSchema.safeParse(await response.json());
    if (!payload.success) {
      throw new ModelError(`agent model response is invalid: ${payload.error.message}`);
    }
    let step: KernelStep;
    try {
      step = kernelStepSchema.parse(
        JSON.parse(stripFence(payload.data.choices[0]?.message.content ?? "")),
      );
    } catch (error) {
      throw new ModelError(`agent model returned an invalid kernel step: ${errorMessage(error)}`);
    }
    return {
      step,
      promptTokens: payload.data.usage?.prompt_tokens ?? 0,
      cachedTokens: payload.data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      completionTokens: payload.data.usage?.completion_tokens ?? 0,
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
