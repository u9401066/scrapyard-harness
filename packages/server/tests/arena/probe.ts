// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { localFetch, nativeInferenceFetch, routerChatDiagnostic } from "../../src/local-network.js";
import { assertModelCatalog, validInferenceModel } from "../../src/model/inference-catalog.js";
import { beginsWithToolMarkup } from "../../src/model/tool-markup.js";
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
  content: z.string().nullish(),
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
  let text = "",
    name = "",
    args = "",
    finish = "",
    unexpected = false;
  for (const item of items) {
    const first = reply.parse(JSON.parse(item)).choices?.[0];
    if (!first) continue;
    if (first.finish_reason) finish = first.finish_reason;
    const content = part.parse((stream ? first.delta : first.message) ?? {});
    text += content.content ?? "";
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
  const markup = beginsWithToolMarkup(text);
  const nativeTool =
    !markup && valid && !unexpected && name === "read_file" && finish === "tool_calls";
  const counted =
    usage.receipts === 1 &&
    usage.prompt > 0 &&
    usage.prompt < 32768 &&
    usage.completion > 0 &&
    usage.completion <= maxTokens;
  return {
    stream,
    nativeTool,
    markup,
    counted,
    prompt: usage.receipts ? usage.prompt : null,
    completion: usage.receipts ? usage.completion : null,
    ready: nativeTool && counted,
  };
}
type Route = "native" | "router-chat";

export async function checkCatalog(base: string, model: string, route: Route = "native") {
  const url = endpoint(base);
  if (!validInferenceModel(model)) throw Error("Expected exactly one approved model");
  const res = await localFetch(`${url}/models`, { signal: AbortSignal.timeout(5000) });
  await assertModelCatalog(res, model, route);
}

export async function probe(base: string, model: string, mode: Route | "tools" = "native") {
  const route = mode === "tools" ? "native" : mode;
  const url = endpoint(base);
  if (!validInferenceModel(model)) throw Error("Expected exactly one approved model");
  const diagnostic = route === "router-chat";
  const results = [];
  const variants =
    mode === "tools"
      ? [
          { choice: "auto", none: true },
          { choice: "required", none: true },
          { choice: "auto", none: false },
          { choice: "required", none: false },
        ]
      : [{ choice: "auto", none: false }];
  for (const { choice, none } of variants) {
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
        tool_choice: choice,
        ...(none ? { reasoning_effort: "none" } : {}),
      };
      const response = diagnostic
        ? await routerChatDiagnostic(url, model, stream)
        : await nativeInferenceFetch(`${url}/chat/completions`, {
            method: "POST",
            body: JSON.stringify(body),
            headers: {
              "content-type": "application/json",
            },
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
      results.push({
        choice,
        effort: none ? "none" : "omitted",
        ...inspectProtocol(Buffer.concat(chunks).toString("utf8"), stream),
      });
    }
  }
  console.table(results.map((row) => ({ route, ...row })));
  if (results.some((r) => !r.ready))
    throw Error("Check adapter protocol and usage before live comparison");
  return results;
}
