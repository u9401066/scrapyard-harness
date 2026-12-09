import { randomUUID } from "node:crypto";
import type { KernelTurn, ToolObservation } from "@scrapyard/kernel";
import { type AgentDefinition, type KernelStep, kernelStepSchema } from "@scrapyard/protocol";
import { z } from "zod";
import type { ILlamaContextEngine } from "../context/llama.js";
import { ModelError } from "../errors.js";
import type { AgentModel, AgentStepGeneration, AgentToolDescriptor } from "./types.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_RECENT_OBSERVATIONS = 6;
const MAX_RECENT_OBSERVATION_CHARS = 12_000;
const MAX_AGED_OBSERVATION_CHARS = 1_200;
const MAX_REPAIR_ATTEMPTS = 2;

const toolCallSchema = z
  .object({
    id: z.string().optional(),
    type: z.string().optional(),
    function: z
      .object({
        name: z.string().min(1),
        arguments: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
      })
      .passthrough(),
  })
  .passthrough();

const responseSchema = z
  .object({
    choices: z
      .array(
        z.object({
          message: z
            .object({
              content: z.string().nullable().optional(),
              tool_calls: z.array(toolCallSchema).optional(),
            })
            .passthrough(),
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
Use the declared tools to inspect, edit, and verify the workspace inside your assigned scope.
Never assume access beyond the listed scoped tools.
When the task is complete, provide a concise final response. For verifier runs, return a JSON object: {"type":"final","content":"...","artifact":{"approved":true|false,"reason":"..."}}.`;

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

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
    const encodedToDescriptor = new Map<string, AgentToolDescriptor>();
    const nameToDescriptor = new Map<string, AgentToolDescriptor>();
    const openAiTools = tools.map((tool) => {
      const encodedName = encodeToolName(tool.name);
      encodedToDescriptor.set(encodedName, tool);
      nameToDescriptor.set(tool.name, tool);
      return {
        type: "function" as const,
        function: {
          name: encodedName,
          description: tool.description,
          parameters: sanitizeToolParameters(tool.inputSchema),
        },
      };
    });

    const messages = buildStableMessages(definition, turn);
    let totalPromptTokens = 0;
    let totalCachedTokens = 0;
    let totalCompletionTokens = 0;
    let lastError = "invalid agent model output";

    for (let attempt = 0; attempt <= MAX_REPAIR_ATTEMPTS; attempt += 1) {
      const request: Record<string, unknown> = {
        model: this.modelId,
        temperature: definition.role === "verifier" ? 0 : 0.15,
        ...(this.context?.requestFields(definition.role, turn.agentRunId) ?? {}),
        stream: false,
        messages,
        ...(openAiTools.length > 0 ? { tools: openAiTools, tool_choice: "auto" } : {}),
      };
      const decoded = await this.invoke(request);
      totalPromptTokens += decoded.usage?.prompt_tokens ?? 0;
      totalCachedTokens += decoded.usage?.prompt_tokens_details?.cached_tokens ?? 0;
      totalCompletionTokens += decoded.usage?.completion_tokens ?? 0;

      const message = decoded.choices[0]?.message;
      try {
        const step = parseAgentStep(definition, message, encodedToDescriptor, nameToDescriptor);
        return {
          step,
          promptTokens: totalPromptTokens,
          cachedTokens: totalCachedTokens,
          completionTokens: totalCompletionTokens,
        };
      } catch (error) {
        lastError = errorMessage(error);
        if (attempt === MAX_REPAIR_ATTEMPTS) {
          break;
        }
        messages.push({
          role: "assistant",
          content: message?.content ?? "",
        });
        messages.push({
          role: "user",
          content: `Your previous response could not be parsed (${lastError}). Either call one valid declared tool or return a valid JSON object matching {"type":"final","content":"...","artifact":{...}}.`,
        });
      }
    }

    throw new ModelError(`agent model returned an invalid kernel step: ${lastError}`);
  }

  private async invoke(request: Record<string, unknown>): Promise<z.infer<typeof responseSchema>> {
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
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      throw new ModelError(`agent model returned invalid JSON: ${errorMessage(error)}`);
    }
    const payload = responseSchema.safeParse(body);
    if (!payload.success) {
      throw new ModelError(`agent model response is invalid: ${payload.error.message}`);
    }
    return payload.data;
  }
}

function buildStableMessages(definition: AgentDefinition, turn: KernelTurn): ChatMessage[] {
  const messages: ChatMessage[] = [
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
        artifacts: turn.artifacts,
      }),
    },
  ];
  const recentThreshold = Math.max(0, turn.observations.length - MAX_RECENT_OBSERVATIONS);
  let cursor = 0;
  while (cursor < turn.observations.length) {
    const first = turn.observations[cursor] as ToolObservation;
    const group: { obs: ToolObservation; index: number }[] = [{ obs: first, index: cursor }];
    cursor += 1;
    if (first.stepIndex !== undefined) {
      while (
        cursor < turn.observations.length &&
        turn.observations[cursor]?.stepIndex === first.stepIndex
      ) {
        group.push({ obs: turn.observations[cursor] as ToolObservation, index: cursor });
        cursor += 1;
      }
    }
    messages.push({
      role: "assistant",
      content: null,
      tool_calls: group.map(({ obs }) => ({
        id: obs.callId,
        type: "function" as const,
        function: {
          name: encodeToolName(obs.name),
          arguments: JSON.stringify(obs.arguments ?? {}),
        },
      })),
    });
    for (const { obs, index } of group) {
      messages.push({
        role: "tool",
        tool_call_id: obs.callId,
        content: formatObservation(obs, index >= recentThreshold),
      });
    }
  }
  if (turn.steering && turn.steering.length > 0) {
    messages.push({
      role: "user",
      content: `Live user steering instructions:\n${turn.steering.map((item) => `- ${item}`).join("\n")}`,
    });
  }
  return messages;
}

function formatObservation(observation: ToolObservation, isRecent: boolean): string {
  const limit = isRecent ? MAX_RECENT_OBSERVATION_CHARS : MAX_AGED_OBSERVATION_CHARS;
  const serialized = JSON.stringify({
    ok: observation.ok,
    output: observation.output,
    ...(observation.error ? { error: observation.error } : {}),
  });
  if (serialized.length <= limit) {
    return serialized;
  }
  const suffix = `...[truncated ${serialized.length - limit} chars]`;
  return `${serialized.slice(0, Math.max(0, limit - suffix.length))}${suffix}`;
}

function parseAgentStep(
  definition: AgentDefinition,
  message: z.infer<typeof responseSchema>["choices"][number]["message"] | undefined,
  encodedToDescriptor: Map<string, AgentToolDescriptor>,
  nameToDescriptor: Map<string, AgentToolDescriptor>,
): KernelStep {
  const nativeCalls = message?.tool_calls;
  if (nativeCalls && nativeCalls.length > 0) {
    const parsedCalls = nativeCalls.slice(0, 8).map((nativeCall) => {
      const rawName = nativeCall.function.name;
      const descriptor = encodedToDescriptor.get(rawName) ?? nameToDescriptor.get(rawName);
      if (!descriptor) {
        throw new Error(`unknown tool name ${JSON.stringify(rawName)}`);
      }
      return {
        id: ensureUuid(nativeCall.id),
        name: descriptor.name,
        group: descriptor.group,
        arguments: parseToolArguments(nativeCall.function.arguments),
      };
    });
    const first = parsedCalls[0];
    if (!first) {
      throw new Error("empty tool_calls array");
    }
    return kernelStepSchema.parse({
      type: "tool",
      call: first,
      ...(parsedCalls.length > 1 ? { calls: parsedCalls } : {}),
    });
  }

  const rawContent = (message?.content ?? "").trim();
  if (!rawContent) {
    throw new Error("assistant returned neither tool_calls nor content");
  }
  const extracted = tryParseJsonObject(rawContent);
  if (extracted) {
    if (extracted.type === "tool" && isRecord(extracted.call)) {
      const rawName = typeof extracted.call.name === "string" ? extracted.call.name : "";
      const descriptor = nameToDescriptor.get(rawName) ?? encodedToDescriptor.get(rawName);
      const group =
        typeof extracted.call.group === "string" ? extracted.call.group : descriptor?.group;
      return kernelStepSchema.parse({
        type: "tool",
        call: {
          id: ensureUuid(extracted.call.id),
          name: descriptor?.name ?? rawName,
          group,
          arguments: isRecord(extracted.call.arguments) ? extracted.call.arguments : {},
        },
      });
    }
    if (extracted.type === "final") {
      return kernelStepSchema.parse({
        type: "final",
        content: typeof extracted.content === "string" ? extracted.content : rawContent,
        artifact: isRecord(extracted.artifact) ? extracted.artifact : null,
      });
    }
    if (definition.role === "verifier" && typeof extracted.approved === "boolean") {
      return kernelStepSchema.parse({
        type: "final",
        content:
          typeof extracted.reason === "string" ? extracted.reason : JSON.stringify(extracted),
        artifact: extracted,
      });
    }
  }

  if (definition.role === "verifier") {
    throw new Error(
      'verifier final response must be JSON with {"type":"final","content":"...","artifact":{"approved":true|false,"reason":"..."}}',
    );
  }
  return kernelStepSchema.parse({
    type: "final",
    content: rawContent,
    artifact: null,
  });
}

function encodeToolName(name: string): string {
  return name.replaceAll(".", "__");
}

function sanitizeToolParameters(schema?: Record<string, unknown>): Record<string, unknown> {
  if (!schema) {
    return { type: "object", properties: {} };
  }
  const cloned = structuredClone(schema);
  delete cloned.$schema;
  return cloned;
}

function parseToolArguments(
  raw: string | Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (raw === undefined) {
    return {};
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return {};
    }
    const parsed = JSON.parse(trimmed) as unknown;
    if (!isRecord(parsed)) {
      throw new Error("tool call arguments must decode to a JSON object");
    }
    return parsed;
  }
  return raw;
}

function ensureUuid(value: unknown): string {
  return typeof value === "string" && UUID_PATTERN.test(value) ? value : randomUUID();
}

function tryParseJsonObject(content: string): Record<string, unknown> | null {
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
  return null;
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
