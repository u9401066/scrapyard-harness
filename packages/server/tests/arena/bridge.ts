// SPDX-License-Identifier: Apache-2.0

import { once } from "node:events";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { localFetch, localUrl } from "../../src/local-network.js";

export const limits = { requests: 8, output: 1024, ms: 90000 };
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
) {
  endpoint(base);
  const usage = blankUsage();
  const dir = await mkdtemp(join(tmpdir(), "scrapyard-inference-"));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limits.ms);
  const server = createServer(async (req, res) => {
    let payload: ReturnType<typeof modelRequest>;
    try {
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") throw Error("Blocked");
      payload = modelRequest(await body(req), model, seed, effort);
    } catch {
      usage.blocked = true;
      res.writeHead(400).end();
      return;
    }
    // Reserve after reading the body. Concurrent requests must share one ceiling.
    if (usage.requests >= limits.requests) {
      usage.exhausted = true;
      res.writeHead(403).end();
      return;
    }
    usage.requests++;
    try {
      const r = await localFetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!r.ok || !r.body) throw Error("Model transport");
      res.writeHead(200, {
        "content-type": payload.stream ? "text/event-stream" : "application/json",
      });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const data of r.body) {
        size += data.length;
        if (size > 4194304) throw Error("Large response");
        chunks.push(Buffer.from(data));
        res.write(data);
      }
      meter(Buffer.concat(chunks).toString("utf8"), payload.stream, usage);
      res.end();
    } catch {
      usage.transport = true;
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  });
  const socket = join(dir, "model.sock");
  async function close() {
    clearTimeout(timer);
    controller.abort();
    server.closeAllConnections();
    server.close();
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
      close,
      base: address && typeof address !== "string" ? `http://127.0.0.1:${address.port}/v1` : "",
    };
  } catch (e) {
    await close();
    throw e;
  }
}
