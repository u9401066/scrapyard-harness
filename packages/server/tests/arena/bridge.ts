// SPDX-License-Identifier: Apache-2.0

import { once } from "node:events";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { localUrl, nativeInferenceFetch } from "../../src/local-network.js";
import { InferenceBoundaryError } from "../../src/model/inference-catalog.js";

export const limits = { requests: 8, output: 1024, ms: 90000 };
// Keep limits immutable for the original three-agent suite fingerprint.
export const outputModes = ["fixed", "adaptive"] as const;
export type OutputMode = (typeof outputModes)[number];
export const outputCaps = { fixed: limits.output, adaptive: 4096 };
export const outputTotal = 8192;
const outputRequest = z.object({
  max_tokens: z.int().positive().max(1_048_576),
  reasoning_effort: z.literal("none").optional(),
});
const outputFinish = z.enum(["length", "stop", "tool_calls", "function_call", "content_filter"]);
const allocation = {
  requested: outputRequest.shape.max_tokens,
  effective: z.int().positive().max(outputCaps.adaptive),
  effort: z.enum(["omitted", "none"]),
};
export const outputCall = z.union([
  z.strictObject({
    ...allocation,
    used: z.int().nonnegative(),
    prompt: z.int().positive(),
    cached: z.int().nonnegative(),
    finish: outputFinish,
  }),
  z.strictObject({
    ...allocation,
    used: z.null(),
    prompt: z.null(),
    cached: z.null(),
    finish: z.literal("transport"),
  }),
]);
type OutputCall = z.infer<typeof outputCall>;
export const usageSchema = z
  .object({
    requests: z.number().int().nonnegative().max(limits.requests),
    receipts: z.number().int().nonnegative().max(limits.requests),
    prompt: z.number().int().nonnegative(),
    completion: z.number().int().nonnegative(),
    cached: z.number().int().nonnegative(),
    truncated: z.number().int().nonnegative(),
    blocked: z.boolean(),
    exhausted: z.boolean(),
    transport: z.boolean(),
  })
  .strict();
export function blankUsage() {
  return {
    requests: 0,
    receipts: 0,
    prompt: 0,
    completion: 0,
    cached: 0,
    truncated: 0,
    blocked: false,
    exhausted: false,
    transport: false,
  };
}
export function endpoint(base: string) {
  const parsed = localUrl(base);
  if (parsed.pathname !== "/v1" || base !== `${parsed.origin}/v1`)
    throw Error("Use a local /v1 base");
  return base;
}
const requestSchema = z.object({
  model: z.literal("bench"),
  stream: z.boolean().default(false),
  messages: z
    .array(
      z.object({
        role: z.enum(["system", "user", "assistant", "tool", "developer"]),
        content: z
          .union([z.string(), z.array(z.object({ type: z.literal("text"), text: z.string() }))])
          .nullish(),
        tool_calls: z
          .array(
            z.object({
              type: z.literal("function"),
              id: z.string(),
              function: z.object({ name: z.string(), arguments: z.string() }),
            }),
          )
          .nullish(),
        tool_call_id: z.string().optional(),
        name: z.string().optional(),
      }),
    )
    .min(1),
  tools: z
    .array(
      z.object({
        type: z.literal("function"),
        function: z.object({
          name: z.string(),
          description: z.string().optional(),
          parameters: z.record(z.string(), z.unknown()),
        }),
      }),
    )
    .optional(),
});
export type Effort = "none" | "omitted";
export function modelRequest(
  input: unknown,
  model: string,
  seed: number,
  effort: Effort = "omitted",
) {
  const { stream, tools, messages } = requestSchema.parse(input);
  return {
    model,
    stream,
    messages,
    ...(tools?.length ? { tools, tool_choice: "auto" } : {}),
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    seed,
    temperature: 0.15,
    max_tokens: limits.output,
    chat_template_kwargs: { enable_thinking: false },
    ...(effort === "none" ? { reasoning_effort: "none" } : {}),
  };
}
const receipt = z.object({
  prompt_tokens: z.number().int().nonnegative(),
  completion_tokens: z.number().int().nonnegative(),
  prompt_tokens_details: z
    .object({ cached_tokens: z.number().int().nonnegative().optional() })
    .nullish(),
});
// Only the non-streaming Scrapyard adapter participates in the output comparison.
// Validate the entire provider response before any unmetered tool call can reach the kernel.
const outputResponse = z.object({
  choices: z.tuple([z.object({ finish_reason: outputFinish })]),
  usage: receipt,
});
function settleOutput(text: string, call: OutputCall, usage: ReturnType<typeof blankUsage>) {
  const { choices, usage: u } = outputResponse.parse(JSON.parse(text));
  const cached = u.prompt_tokens_details?.cached_tokens ?? 0;
  if (!u.prompt_tokens || cached > u.prompt_tokens || u.completion_tokens > call.effective)
    throw Error("Invalid output receipt");
  const finish = choices[0].finish_reason;
  Object.assign(call, { finish, used: u.completion_tokens, prompt: u.prompt_tokens, cached });
  usage.prompt += u.prompt_tokens;
  usage.completion += u.completion_tokens;
  usage.cached += cached;
  if (finish === "length") usage.truncated++;
  usage.receipts++;
}
export function meter(text: string, stream: boolean, usage: ReturnType<typeof blankUsage>) {
  const events = stream
    ? text
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((l) => l.slice(5).trim())
        .filter((s) => s && s !== "[DONE]")
    : [text];
  let seen = false;
  for (const event of events) {
    const row = JSON.parse(event);
    if (row.choices?.[0]?.finish_reason === "length") usage.truncated++;
    if (!row.usage) continue;
    if (seen) throw Error("Ambiguous usage");
    const u = receipt.parse(row.usage);
    if ((u.prompt_tokens_details?.cached_tokens ?? 0) > u.prompt_tokens)
      throw Error("Invalid token count");
    usage.prompt += u.prompt_tokens;
    usage.completion += u.completion_tokens;
    usage.cached += u.prompt_tokens_details?.cached_tokens ?? 0;
    seen = true;
  }
  if (seen) usage.receipts++;
}
async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw Error("Large input");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
export async function bridge(
  base: string,
  model: string,
  seed: number,
  external: boolean,
  effort: Effort = "omitted",
  policy?: OutputMode,
) {
  endpoint(base);
  if (policy && (external || effort !== "omitted")) throw Error("Invalid output comparison");
  const usage = blankUsage();
  const calls: OutputCall[] = [];
  let settled = Promise.resolve();
  const dir = await mkdtemp(join(tmpdir(), "scrapyard-inference-"));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limits.ms);
  const server = createServer(async (req, res) => {
    // The synthetic in-process Agent sees only its bench alias. The outbound
    // bridge independently verifies the actual destination on every POST.
    if (!external && req.method === "GET" && req.url === "/v1/models") {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "bench" }] }));
      return;
    }
    let payload: ReturnType<typeof modelRequest>;
    let requested: number | undefined;
    try {
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") throw Error("Blocked");
      const input = await body(req);
      const demand = policy ? outputRequest.parse(input) : undefined;
      requested = demand?.max_tokens;
      payload = modelRequest(input, model, seed, demand?.reasoning_effort ?? effort);
      if (policy && payload.stream) throw Error("Invalid output protocol");
    } catch {
      usage.blocked = true;
      res.writeHead(400).end();
      return;
    }
    // Output-mode requests are serial, so each allowance uses settled completion tokens.
    let release: (() => void) | undefined;
    if (policy) {
      const previous = settled;
      settled = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
    }
    try {
      if (usage.transport || controller.signal.aborted) {
        res.writeHead(502).end();
        return;
      }
      if (usage.requests >= limits.requests || (policy && usage.completion >= outputTotal)) {
        usage.exhausted = true;
        res.writeHead(403).end();
        return;
      }
      let call: OutputCall | undefined;
      if (policy && requested !== undefined) {
        payload.max_tokens = Math.min(
          requested,
          outputCaps[policy],
          outputTotal - usage.completion,
        );
        call = {
          requested,
          effective: payload.max_tokens,
          effort: payload.reasoning_effort === "none" ? "none" : "omitted",
          used: null,
          prompt: null,
          cached: null,
          finish: "transport",
        };
        calls.push(call);
      }
      usage.requests++;
      const r = await nativeInferenceFetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!r.ok || !r.body) throw Error("Model transport");
      if (!call)
        res.writeHead(200, {
          "content-type": payload.stream ? "text/event-stream" : "application/json",
        });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const data of r.body) {
        size += data.length;
        if (size > 4194304) throw Error("Large response");
        chunks.push(Buffer.from(data));
        if (!call) res.write(data);
      }
      const bytes = Buffer.concat(chunks);
      if (call) {
        settleOutput(bytes.toString("utf8"), call, usage);
        res.writeHead(200, { "content-type": "application/json" });
        res.write(bytes);
      } else meter(bytes.toString("utf8"), payload.stream, usage);
      res.end();
    } catch (error) {
      if (error instanceof InferenceBoundaryError) usage.blocked = true;
      usage.transport = true;
      if (!res.headersSent) res.writeHead(502);
      res.end();
    } finally {
      release?.();
    }
  });
  const socket = join(dir, "model.sock");
  async function close() {
    clearTimeout(timer);
    controller.abort();
    server.closeAllConnections();
    server.close();
    await settled;
    await rm(dir, { recursive: true, force: true });
  }
  try {
    if (external) server.listen(socket);
    else server.listen(0, "127.0.0.1");
    await once(server, "listening");
    if (external) await chmod(socket, 0o600);
    const address = server.address();
    return {
      dir,
      usage,
      calls,
      close,
      base: address && typeof address !== "string" ? `http://127.0.0.1:${address.port}/v1` : "",
    };
  } catch (e) {
    await close();
    throw e;
  }
}
