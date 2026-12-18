// SPDX-License-Identifier: Apache-2.0

import type { ContextMeter } from "@scrapyard/protocol";
import { z } from "zod";

export type TokenCount = Pick<ContextMeter, "source" | "tokenized">;

// This is a route-local measurement, not a generator. Never follow redirects
// or persist the rendered prompt, IDs, response or error bodies.
export async function countLlamaPrompt(
  base: string,
  key: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<TokenCount> {
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(2500);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const url = new URL(base);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw Error("Invalid route");
    const prefix = url.pathname.replace(/\/$/, "").replace(/\/v1$/, "");
    const send = async (path: string, data: object) => {
      const text = JSON.stringify(data);
      if (Buffer.byteLength(text) > 2_097_152) throw Error("Too large");
      url.pathname = prefix + path;
      const response = await fetch(url.toString(), {
        method: "POST",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          ...(key ? { authorization: "Bearer " + key } : {}),
        },
        body: text,
        signal: combined,
      });
      const reader = response.body?.getReader();
      if (!reader) throw Error("No body");
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        if (!response.ok) throw Error("Unavailable");
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > 4_194_304) throw Error("Oversized tokenizer result");
          chunks.push(value);
        }
        return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
      } finally {
        void reader.cancel().catch(() => {});
      }
    };
    const { prompt } = z
      .object({ prompt: z.string().min(1) })
      .parse(await send("/apply-template", body));
    const { tokens } = z
      .object({ tokens: z.array(z.number().int().nonnegative()).min(1).max(1048576) })
      .parse(
        await send("/tokenize", {
          content: prompt,
          add_special: true,
          parse_special: true,
          with_pieces: false,
        }),
      );
    combined.throwIfAborted();
    return { source: "llama-cpp", tokenized: tokens.length };
  } catch {
    signal?.throwIfAborted();
    return { source: "fallback" };
  }
}
