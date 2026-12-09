import { randomUUID } from "node:crypto";
import type { KernelTurn, ToolObservation } from "@scrapyard/kernel";
import { type AgentDefinition, type KernelStep, kernelStepSchema } from "@scrapyard/protocol";
import { z } from "zod";
import type { ILlamaContextEngine } from "../context/llama.js";
import { ModelError } from "../errors.js";
import type { AgentModel, AgentStepGeneration, AgentToolDescriptor } from "./types.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_OBSERVATION_CHARS = 8_000;
const OBSERVATION_HEAD_CHARS = 4_500;
const OBSERVATION_TAIL_CHARS = 3_300;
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
    private readonly streaming = false,
  ) {
    this.modelId = modelId;
  }

  async step(
    definition: AgentDefinition,
    turn: KernelTurn,
    tools: readonly AgentToolDescriptor[],
    signal?: AbortSignal,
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
        stream: this.streaming,
        ...(this.streaming ? { stream_options: { include_usage: true } } : {}),
        messages,
        ...(openAiTools.length > 0 ? { tools: openAiTools, tool_choice: "auto" } : {}),
      };
      const decoded = await this.invoke(request, signal);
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

  private async invoke(
    request: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof responseSchema>> {
    const maxTransientAttempts = 3;
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < maxTransientAttempts; attempt += 1) {
      if (signal?.aborted) {
        throw new ModelError("agent model request was aborted");
      }
      const timeoutSignal = AbortSignal.timeout(this.timeoutSeconds * 1_000);
      const combinedSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
      let response: Response;
      try {
        response = await fetch(`${this.baseUrl.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.apiKey}`,
            "content-type": "application/json",
          },
          signal: combinedSignal,
          body: JSON.stringify(request),
        });
      } catch (error) {
        if (signal?.aborted) {
          throw new ModelError(`agent model request was aborted: ${errorMessage(error)}`);
        }
        lastError = new ModelError(`agent model request failed: ${errorMessage(error)}`);
        if (attempt < maxTransientAttempts - 1) {
          await sleepWithAbort(200 * 2 ** attempt, signal);
          continue;
        }
        throw lastError;
      }
      if (!response.ok) {
        const bodyText = await response.text();
        lastError = new ModelError(
          `agent model request failed with HTTP ${response.status}: ${bodyText}`,
        );
        const isTransient =
          response.status === 429 ||
          response.status === 502 ||
          response.status === 503 ||
          response.status === 504;
        if (isTransient && attempt < maxTransientAttempts - 1) {
          await sleepWithAbort(200 * 2 ** attempt, signal);
          continue;
        }
        throw lastError;
      }
      const contentType = response.headers.get("content-type") ?? "";
      if (this.streaming || contentType.includes("text/event-stream")) {
        return parseSseCompletion(await response.text());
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
    throw lastError ?? new ModelError("agent model request failed");
  }
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new ModelError("agent model request was aborted");
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ModelError("agent model request was aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseSseCompletion(rawSse: string): z.infer<typeof responseSchema> {
  let content = "";
  const toolCalls = new Map<number, { id: string; name: string; arguments: string }>();
  let usage: z.infer<typeof responseSchema>["usage"];

  for (const rawLine of rawSse.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) {
      continue;
    }
    const data = line.slice("data:".length).trim();
    if (!data || data === "[DONE]") {
      continue;
    }
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(data) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (isRecord(chunk.usage)) {
      usage = chunk.usage as z.infer<typeof responseSchema>["usage"];
    }
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    const delta = isRecord(choices[0]) && isRecord(choices[0].delta) ? choices[0].delta : null;
    if (!delta) {
      continue;
    }
    if (typeof delta.content === "string") {
      content += delta.content;
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const item of delta.tool_calls) {
        if (!isRecord(item)) {
          continue;
        }
        const index = typeof item.index === "number" ? item.index : 0;
        const entry = toolCalls.get(index) ?? { id: "", name: "", arguments: "" };
        if (typeof item.id === "string" && item.id) {
          entry.id = item.id;
        }
        if (isRecord(item.function)) {
          if (typeof item.function.name === "string") {
            entry.name += item.function.name;
          }
          if (typeof item.function.arguments === "string") {
            entry.arguments += item.function.arguments;
          }
        }
        toolCalls.set(index, entry);
      }
    }
  }

  const orderedCalls = [...toolCalls.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, entry]) => ({
      id: entry.id || randomUUID(),
      type: "function",
      function: {
        name: entry.name,
        arguments: entry.arguments || "{}",
      },
    }))
    .filter((call) => call.function.name.length > 0);

  return responseSchema.parse({
    choices: [
      {
        message: {
          content: content || null,
          ...(orderedCalls.length > 0 ? { tool_calls: orderedCalls } : {}),
        },
      },
    ],
    ...(usage ? { usage } : {}),
  });
}

function buildStableMessages(definition: AgentDefinition, turn: KernelTurn): ChatMessage[] {
  const projectionText =
    typeof turn.artifacts.midLoopProjection === "string" ? turn.artifacts.midLoopProjection : null;
  const projectionCutoff =
    typeof turn.artifacts.midLoopProjectionCutoff === "number"
      ? turn.artifacts.midLoopProjectionCutoff
      : 0;
  const stableArtifacts = { ...turn.artifacts };
  delete stableArtifacts.midLoopProjection;
  delete stableArtifacts.midLoopProjectionCutoff;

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
        artifacts: stableArtifacts,
      }),
    },
  ];

  let startCursor = 0;
  if (projectionText && projectionCutoff > 0 && projectionCutoff <= turn.observations.length) {
    messages.push({
      role: "user",
      content: `${projectionText}\n(Compacted ${projectionCutoff} earlier tool observations deterministically from Git/EventStore state.)`,
    });
    startCursor = projectionCutoff;
  }

  let cursor = startCursor;
  while (cursor < turn.observations.length) {
    const first = turn.observations[cursor] as ToolObservation;
    const group: ToolObservation[] = [first];
    cursor += 1;
    if (first.stepIndex !== undefined) {
      while (
        cursor < turn.observations.length &&
        turn.observations[cursor]?.stepIndex === first.stepIndex
      ) {
        group.push(turn.observations[cursor] as ToolObservation);
        cursor += 1;
      }
    }
    messages.push({
      role: "assistant",
      content: null,
      tool_calls: group.map((obs) => ({
        id: obs.callId,
        type: "function" as const,
        function: {
          name: encodeToolName(obs.name),
          arguments: JSON.stringify(obs.arguments ?? {}),
        },
      })),
    });
    for (const obs of group) {
      messages.push({
        role: "tool",
        tool_call_id: obs.callId,
        content: formatObservationImmutable(obs),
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

/**
 * Formats a tool observation once with deterministic head+tail preservation.
 * Because earlier observations are never retroactively rewritten as the loop
 * advances, KV-cache prefixes stay valid across steps.
 */
function formatObservationImmutable(observation: ToolObservation): string {
  const serialized = JSON.stringify({
    ok: observation.ok,
    output: observation.output,
    ...(observation.error ? { error: observation.error } : {}),
  });
  if (serialized.length <= MAX_OBSERVATION_CHARS) {
    return serialized;
  }
  const omitted = serialized.length - OBSERVATION_HEAD_CHARS - OBSERVATION_TAIL_CHARS;
  return `${serialized.slice(0, OBSERVATION_HEAD_CHARS)}\n...[omitted ${omitted} chars; middle truncated to preserve KV-cache stability]...\n${serialized.slice(-OBSERVATION_TAIL_CHARS)}`;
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
