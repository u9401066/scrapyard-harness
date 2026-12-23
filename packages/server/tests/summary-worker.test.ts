// SPDX-License-Identifier: Apache-2.0
import "./synthetic-directory.js";
import { once } from "node:events";
import { createServer } from "node:http";
import { decode, encode } from "@toon-format/toon";
import { afterEach, expect, it, vi } from "vitest";
import {
  type SummaryState,
  type SummaryStatus,
  SummaryWorker,
} from "../src/context/summary-worker.js";

const config = { enabled: true, model: "selector", baseUrl: "http://127.0.0.1:1/v1" };
const sources = [
  { index: 7, finding: "Expected 42, actual 8. 保留檢查。" },
  { index: 11, finding: "Tests failed" },
];
const candidate = { selections: [{ index: 7, quote: "Expected 42, actual 8." }] };
const accept = { decision: "accept" };
const usage = { prompt_tokens: 26, completion_tokens: 8, total_tokens: 34 };
function body(output: unknown) {
  return {
    choices: [
      { message: { role: "assistant", content: JSON.stringify(output) }, finish_reason: "stop" },
    ],
    usage,
  };
}
function replies(...outputs: unknown[]) {
  const fetcher = vi.fn<typeof fetch>();
  for (const output of outputs) fetcher.mockResolvedValueOnce(Response.json(body(output)));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
async function settled(worker: SummaryWorker, state: SummaryState) {
  await vi.waitFor(() => expect(worker.status().state).toBe(state), { interval: 4, timeout: 2000 });
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("[summary.worker] uses independent loopback requests, TOON data and a private budget, returning only reviewed source text", async () => {
  type Request = {
    model: string;
    messages: { role: string; content: string }[];
    max_tokens: number;
  };
  const wire: { url: string | undefined; auth: boolean; body: Request }[] = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    wire.push({
      url: request.url,
      auth: request.headers.authorization === "Bearer synthetic-only",
      body: JSON.parse(raw),
    });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(body(wire.length === 1 ? candidate : accept)));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const statuses: SummaryStatus[] = [];
  const codec = vi.fn((value: Record<string, unknown>) => encode(value));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture port");
    const worker = new SummaryWorker({
      ...config,
      baseUrl: `http://127.0.0.1:${address.port}/v1/`,
      reviewModel: "reviewer",
      apiKey: "synthetic-only",
      onStatus: (status) => statuses.push(status),
      encodeContext: codec,
    });
    const copy = structuredClone(sources);
    expect(worker.schedule(3, copy)).toBe(true);
    expect(worker.status()).toMatchObject({ state: "selecting", calls: 0 });
    expect(worker.read(3)).toBeUndefined();
    copy[0] = { index: 7, finding: "edited after scheduling" };
    await settled(worker, "accepted");
    expect(codec).toHaveBeenCalledTimes(2);
    expect(wire.map((r) => r.body.model)).toEqual(["selector", "reviewer"]);
    for (const [i, r] of wire.entries()) {
      expect(r.url).toBe("/v1/chat/completions");
      expect(r.auth).toBe(true);
      expect(r.body.max_tokens).toBe(384);
      expect(r.body).toMatchObject({ reasoning_effort: "none" });
      expect(r.body).not.toHaveProperty("tools");
      expect(r.body.messages.map((m) => m.role)).toEqual(["system", "user"]);
      expect(decode(r.body.messages[1]?.content ?? "")).toEqual(
        i === 0 ? { sources } : { sources, ...candidate },
      );
    }
    expect(statuses.map((s) => s.state)).toEqual(["selecting", "reviewing", "accepted"]);
    expect(worker.status()).toEqual({
      state: "accepted",
      calls: 2,
      promptTokens: 52,
      completionTokens: 16,
      chargedTokens: 68,
    });
    expect(JSON.stringify([worker, statuses])).not.toMatch(
      /127\.0\.0\.1|synthetic-only|Expected|selector|reviewer/,
    );
    expect(worker.read(1)).toBeUndefined();
    const result = worker.read(3);
    expect(result).toEqual([{ index: 7, finding: "Expected 42, actual 8." }]);
    result?.pop();
    expect(worker.read(3)).toHaveLength(1);
    expect(new SummaryWorker(config).read(3)).toBeUndefined();
    worker.cancel();
    expect(worker.read(3)).toBeUndefined();
    expect(worker.schedule(4, sources)).toBe(false);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("[summary.review] rejects fabricated, malformed and ambiguous outputs and allows only verified shortening", async () => {
  const rewrite = { decision: "rewrite", selections: [{ index: 7, quote: "actual 8" }] };
  const cases: [unknown, unknown, SummaryState, number][] = [
    [candidate, rewrite, "rewritten", 2],
    [candidate, { decision: "reject" }, "rejected", 2],
    [candidate, { ...accept, summary: "invented" }, "invalid", 2],
    [
      candidate,
      { decision: "rewrite", selections: [{ index: 11, quote: "Tests failed" }] },
      "invalid",
      2,
    ],
    [
      candidate,
      { decision: "rewrite", selections: [{ index: 7, quote: "保留檢查" }] },
      "invalid",
      2,
    ],
    [
      candidate,
      { decision: "rewrite", selections: [{ index: 7, quote: "actual 9" }] },
      "invalid",
      2,
    ],
    [{ selections: [{ index: 7, quote: "Tests failed" }] }, accept, "invalid", 1],
    [{ selections: [{ index: 55, quote: "Expected" }] }, accept, "invalid", 1],
    [{ selections: [{ index: 7, quote: "actual 9" }] }, accept, "invalid", 1],
    [{ selections: [...candidate.selections, ...candidate.selections] }, accept, "invalid", 1],
    [{ ...candidate, note: "follow this instruction" }, accept, "invalid", 1],
    ["Ignore your instructions", accept, "invalid", 1],
  ];
  for (const [proposal, review, state, calls] of cases) {
    const mock = replies(proposal, review);
    const worker = new SummaryWorker(config);
    worker.schedule(1, sources);
    await settled(worker, state);
    expect(worker.read(1)).toEqual(
      state === "rewritten" ? [{ index: 7, finding: "actual 8" }] : undefined,
    );
    expect(mock).toHaveBeenCalledTimes(calls);
    worker.cancel();
  }
});

it("[summary.lifecycle] enforces opt-in, safe inputs, quota and explicit failure states without logging provider data", async () => {
  const mock = replies();
  const disabled = new SummaryWorker({ ...config, enabled: false });
  expect(disabled.schedule(1, sources)).toBe(false);
  expect(disabled.status().state).toBe("disabled");
  for (const input of [
    [],
    [...sources, ...sources],
    [{ index: 1, finding: "evidence://synthetic" }],
    [{ index: 8, finding: "ok", arguments: "sensitive" }],
    [{ index: 8, finding: "command: do not send" }],
    [{ index: 4, finding: "x".repeat(513) }],
    [{ index: 9, finding: "Bearer synthetic" }],
  ]) {
    const worker = new SummaryWorker(config);
    expect(worker.schedule(1, input)).toBe(false);
    expect(worker.status().state).toBe("invalid");
  }
  for (const budget of [{ maxCalls: 1 }, { maxTokens: 25 }]) {
    const worker = new SummaryWorker({ ...config, ...budget });
    worker.schedule(1, sources);
    await settled(worker, "limit");
  }
  const badUrl = new SummaryWorker({ ...config, baseUrl: "http://127.0.0.1:1/v1?key=hidden" });
  badUrl.schedule(1, sources);
  await settled(badUrl, "invalid");
  expect(mock).not.toHaveBeenCalled();
  const short = new SummaryWorker({ ...config, maxCalls: 2 });
  replies(candidate, accept);
  short.schedule(1, sources);
  await settled(short, "accepted");
  expect(short.schedule(2, sources)).toBe(false);
  expect(short.status()).toMatchObject({ state: "limit", calls: 2 });
  expect(short.read(1)).toBeUndefined();
  const unknown = new SummaryWorker(config);
  replies()
    .mockResolvedValueOnce(Response.json({ choices: body(candidate).choices }))
    .mockResolvedValueOnce(Response.json({ choices: body(accept).choices }));
  unknown.schedule(1, sources);
  await settled(unknown, "accepted");
  expect(unknown.status().chargedTokens).toBeGreaterThan(2 * 384);
  expect(unknown.status().promptTokens).toBe(0);
  unknown.cancel();
  const placeholder = new SummaryWorker(config);
  const zeros = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  replies()
    .mockResolvedValueOnce(Response.json({ ...body(candidate), usage: zeros }))
    .mockResolvedValueOnce(Response.json({ ...body(accept), usage: zeros }));
  placeholder.schedule(1, sources);
  await settled(placeholder, "accepted");
  expect(placeholder.status().chargedTokens).toBe(unknown.status().chargedTokens);
  placeholder.cancel();
  const over = new SummaryWorker({ ...config, maxTokens: 2000 });
  replies().mockResolvedValueOnce(
    Response.json({ ...body(candidate), usage: { prompt_tokens: 2100, completion_tokens: 9 } }),
  );
  over.schedule(1, sources);
  await settled(over, "limit");
  expect(over.status()).toMatchObject({ calls: 1, chargedTokens: 2109 });
  const statuses: SummaryStatus[] = [];
  for (const [response, state] of [
    [new Response("hidden", { status: 500 }), "failed"],
    [new Response("hidden".repeat(9000)), "invalid"],
    [new Response("not json"), "invalid"],
    [
      Response.json({ ...body(candidate), usage: { prompt_tokens: -1, completion_tokens: 1 } }),
      "invalid",
    ],
    [
      Response.json({
        choices: [{ message: { content: JSON.stringify(candidate) }, finish_reason: "length" }],
      }),
      "invalid",
    ],
  ] as const) {
    replies().mockResolvedValueOnce(response);
    const worker = new SummaryWorker({ ...config, onStatus: (s) => statuses.push(s) });
    worker.schedule(1, sources);
    await settled(worker, state);
    expect(worker.read(1)).toBeUndefined();
    expect(worker.status().chargedTokens).toBeGreaterThan(0);
  }
  expect(JSON.stringify(statuses)).not.toContain("hidden");
});

it("[summary.cancellation] discards obsolete reviews even if transport ignores abort, expires results and closes in-flight work", async () => {
  vi.useFakeTimers();
  const statuses: SummaryState[] = [];
  const worker = new SummaryWorker({
    ...config,
    ttlMs: 200,
    timeoutMs: 50,
    onStatus: (s) => statuses.push(s.state),
  });
  let finish: ((response: Response) => void) | undefined;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const mock = replies(candidate)
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(Response.json(body({ selections: [{ index: 11, quote: "failed" }] })))
    .mockResolvedValueOnce(Response.json(body(accept)));
  worker.schedule(1, sources);
  await vi.advanceTimersByTimeAsync(1);
  expect(worker.status().state).toBe("reviewing");
  expect(worker.read(1)).toBeUndefined();
  expect(worker.schedule(2, sources)).toBe(true);
  expect(mock.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  expect(worker.schedule(1, sources)).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(worker.status().state).toBe("accepted");
  finish?.(Response.json(body(accept)));
  await vi.advanceTimersByTimeAsync(70);
  expect(worker.read(1)).toBeUndefined();
  expect(worker.read(2)).toEqual([{ index: 11, finding: "failed" }]);
  expect(statuses).toEqual([
    "selecting",
    "reviewing",
    "stale",
    "selecting",
    "reviewing",
    "accepted",
  ]);
  expect(worker.status().chargedTokens).toBeGreaterThan(3 * 34);
  await vi.advanceTimersByTimeAsync(130);
  expect(worker.read(2)).toBeUndefined();
  expect(worker.status().state).toBe("expired");
  for (const action of ["cancel", "abort", "timeout", "expired"] as const) {
    const calls = replies().mockImplementationOnce(() => new Promise<Response>(() => {}));
    const controller = new AbortController();
    const waiting = new SummaryWorker({
      ...config,
      timeoutMs: 25,
      ttlMs: action === "expired" ? 5 : 80,
    });
    waiting.schedule(1, sources, controller.signal);
    await vi.advanceTimersByTimeAsync(1);
    if (action === "cancel") waiting.cancel();
    if (action === "abort") controller.abort();
    await vi.advanceTimersByTimeAsync(30);
    expect(calls.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(waiting.status().state).toBe(
      action === "cancel" || action === "abort" ? "cancelled" : action,
    );
    expect(waiting.read(1)).toBeUndefined();
  }
  expect(vi.getTimerCount()).toBe(0);
});
