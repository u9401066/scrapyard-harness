// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { localFetch } from "../../src/local-network.js";
import { blankUsage, endpoint, meter } from "./bridge.js";

const maxTokens = 256;
const reply = z.object({
  choices: z
    .array(
      z.object({
        index: z.number().int().optional(),
        finish_reason: z.string().nullish(),
        message: z.unknown().optional(),
        delta: z.unknown().optional(),
      }),
    )
    .optional(),
});
const part = z.object({
  tool_calls: z
    .array(
      z.object({
        index: z.number().optional(),
        function: z
          .object({ name: z.string().nullish(), arguments: z.string().nullish() })
          .optional(),
      }),
    )
    .nullish(),
});

export function inspectProtocol(raw: string, stream: boolean) {
  const usage = blankUsage();
  meter(raw, stream, usage);
  const items = stream
    ? raw
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .filter((line) => line && line !== "[DONE]")
    : [raw];
  let name = "",
    args = "",
    finish = "",
    unexpected = false;
  for (const item of items) {
    const first = reply.parse(JSON.parse(item)).choices?.[0];
    if (!first) continue;
    if (first.finish_reason) finish = first.finish_reason;
    const content = part.parse((stream ? first.delta : first.message) ?? {});
    for (const call of content.tool_calls ?? []) {
      if (call.index) unexpected = true;
      name += call.function?.name ?? "";
      args += call.function?.arguments ?? "";
    }
  }
  let valid = false;
  try {
    valid = z.strictObject({ path: z.literal("index.ts") }).safeParse(JSON.parse(args)).success;
  } catch {
    valid = false;
  }
  const nativeTool = valid && !unexpected && name === "read_file" && finish === "tool_calls";
  const counted =
    usage.receipts === 1 &&
    usage.prompt > 0 &&
    usage.prompt < 32768 &&
    usage.completion > 0 &&
    usage.completion <= maxTokens;
  return {
    stream,
    nativeTool,
    counted,
    prompt: usage.receipts ? usage.prompt : null,
    completion: usage.receipts ? usage.completion : null,
    ready: nativeTool && counted,
  };
}
export async function probe(base: string, model: string) {
  const url = endpoint(base);
  const res = await localFetch(`${url}/models`, { signal: AbortSignal.timeout(5000) });
  if (
    !res.ok ||
    z
      .object({ data: z.array(z.object({ id: z.string() })) })
      .parse(await res.json())
      .data.filter((m) => m.id === model).length !== 1
  )
    throw Error("Expected exactly one approved model");
  const results = [];
  for (const stream of [false, true]) {
    const body = {
      model,
      messages: [
        {
          role: "user",
          content: "Use the read_file tool to read index.ts now. Do not answer in prose.",
        },
      ],
      max_tokens: maxTokens,
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      temperature: 0.15,
      seed: 441,
      chat_template_kwargs: { enable_thinking: false },
      tools: [
        {
          type: "function",
          function: {
            name: "read_file",
            description: "Read a single workspace file.",
            parameters: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"],
            },
          },
        },
      ],
      tool_choice: "auto",
    };
    const response = await localFetch(`${url}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(35000),
    });
    if (!response.ok || !response.body) throw Error("Check adapter protocol");
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 1048576) throw Error("Check adapter response size");
      chunks.push(Buffer.from(chunk));
    }
    results.push(inspectProtocol(Buffer.concat(chunks).toString("utf8"), stream));
  }
  console.table(results);
  if (results.some((r) => !r.ready))
    throw Error("Check adapter protocol and usage before live comparison");
}
