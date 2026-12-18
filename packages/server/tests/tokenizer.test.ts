// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { countLlamaPrompt } from "../src/context/tokenizer.js";

afterEach(() => vi.unstubAllGlobals());

it("[context.tokenizer] renders messages and native tools on the selected route and counts the rendered template", async () => {
  const network = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ prompt: "範例" }))
    .mockResolvedValueOnce(Response.json({ tokens: [0, 23, 56] }));
  vi.stubGlobal("fetch", network);
  const body = {
    model: "fixture",
    messages: [{ role: "user", content: "test" }],
    tools: [{ type: "function" }],
  };
  expect(await countLlamaPrompt("https://example.invalid/local/v1/", "", body)).toEqual({
    source: "llama-cpp",
    tokenized: 3,
  });
  expect(network.mock.calls.map(([url]) => url)).toEqual([
    "https://example.invalid/local/apply-template",
    "https://example.invalid/local/tokenize",
  ]);
  for (const [, init] of network.mock.calls)
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
    });
  expect(JSON.parse(String(network.mock.calls[0]?.[1]?.body))).toEqual(body);
  expect(JSON.parse(String(network.mock.calls[1]?.[1]?.body))).toEqual({
    content: "範例",
    add_special: true,
    parse_special: true,
    with_pieces: false,
  });
});

it("[context.fallback] reports unavailable, oversized and malformed measurements without replaying response bodies and respects cancellation", async () => {
  const network = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", network);
  const url = "https://example.invalid/v1";
  const fallback = { source: "fallback" };
  expect(await countLlamaPrompt(url + "?x=1", "", {})).toEqual(fallback);
  expect(await countLlamaPrompt(url, "", { messages: ["字".repeat(700000)] })).toEqual(fallback);
  expect(network).not.toHaveBeenCalled();
  network
    .mockResolvedValueOnce(new Response("private", { status: 503 }))
    .mockResolvedValueOnce(Response.json({ prompt: "test" }))
    .mockResolvedValueOnce(Response.json({ tokens: [-1] }))
    .mockResolvedValueOnce(Response.json({ prompt: "x".repeat(4194304) }))
    .mockRejectedValueOnce(new Error("sensitive"));
  for (let i = 0; i < 4; i++) expect(await countLlamaPrompt(url, "", {})).toEqual(fallback);
  const stop = new AbortController();
  network.mockImplementationOnce(async () => {
    stop.abort();
    throw Error("private");
  });
  await expect(countLlamaPrompt(url, "", {}, stop.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  await expect(countLlamaPrompt(url, "", {}, stop.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(network).toHaveBeenCalledTimes(6);
});
