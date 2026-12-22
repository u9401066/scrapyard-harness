// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { consult, evaluateContext, exportBlind, liveTarget, scoreBlind } from "./live-context.js";

afterEach(() => vi.unstubAllGlobals());

it("[context.eval] grades matched synthetic records using scoped DSH reads, compression and one explicit recall", async () => {
  const network = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", network);
  const result = await evaluateContext();
  expect(network).not.toHaveBeenCalled();
  expect(result).toMatchObject({ mode: "fixture", modelHash: null, retrieval: "scripted" });
  expect(result.rows).toHaveLength(9);
  const published = JSON.parse(
    await readFile(
      new URL("../../../apps/chat-ui/src/lib/components/context-fixture.json", import.meta.url),
      "utf8",
    ),
  );
  expect(published).toEqual(
    result.totals.map(({ arm, attempted, completed, exact, lookups }) => ({
      arm,
      attempted,
      completed,
      exact,
      lookups,
      chars: result.rows.filter((x) => x.arm === arm).reduce((n, x) => n + x.chars, 0),
    })),
  );
  expect(result.totals).toMatchObject([
    { arm: "full", exact: 3, lookups: 0 },
    { arm: "compact", exact: 0, early: 3, number: 0, correction: 3, lookups: 0 },
    { arm: "recall", exact: 3, lookups: 3, completionRate: 1 },
  ]);
  expect(result.paired).toEqual([
    { against: "full", improved: 0, regressed: 0 },
    { against: "compact", improved: 3, regressed: 0 },
  ]);
  for (const row of result.rows) {
    expect(row.usage).toBeNull();
    expect(row.ms).toBeNull();
    if (row.arm !== "full")
      expect(row.chars).toBeLessThan(
        result.rows.find((s) => s.task === row.task && s.arm === "full")!.chars,
      );
  }
  expect(JSON.stringify(result)).not.toMatch(
    /Ledger ceiling|evidence:\/\/|Constraint:|74319|settlement currency/,
  );
});

it("[context.evalguard] rejects implicit or credential-bearing targets, counts real response usage only and never logs free text", async () => {
  for (const base of [
    undefined,
    "missing",
    "https://example.invalid/",
    "https://example.invalid/v1",
    "https://name@example.invalid/v1",
    "https://example.invalid/v1?token=x",
    "https://example.invalid/api/v1",
  ])
    expect(() => liveTarget(base, "example")).toThrow();
  const base = "https://127.0.0.1/v1";
  expect(() => liveTarget(base, undefined)).toThrow();
  expect(() => liveTarget(base, " ")).toThrow();
  const target = liveTarget(base, "synthetic-model");
  const usage = {
    prompt_tokens: 103,
    completion_tokens: 17,
    prompt_tokens_details: { cached_tokens: 41 },
  };
  const answer = { currency: "EUR", ceiling: 74319, fee: 26 };
  const ok = (fields = {}) =>
    Response.json({
      usage,
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer) } }],
      ...fields,
    });
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(ok())
    .mockResolvedValueOnce(new Response("context_length_exceeded private-data", { status: 400 }))
    .mockResolvedValueOnce(ok({ choices: [{ finish_reason: "length" }] }))
    .mockResolvedValueOnce(ok({ choices: [{ message: { refusal: "private-data" } }] }))
    .mockResolvedValueOnce(ok({ choices: [{ message: { content: "private-data" } }] }))
    .mockResolvedValueOnce(ok({ model: "wrong-model" }))
    .mockRejectedValueOnce(new Error("private-data"))
    .mockResolvedValueOnce(ok({ usage: undefined }))
    .mockResolvedValueOnce(ok({ usage: { prompt_tokens: -1, completion_tokens: 1 } }));
  const result = await evaluateContext(target, send);
  expect(send).toHaveBeenCalledTimes(9);
  for (const [url, init] of send.mock.calls) {
    expect(url).toBe(base + "/chat/completions");
    expect(init).toMatchObject({ redirect: "error", credentials: "omit", method: "POST" });
    expect(Object.keys(init?.headers ?? {})).toEqual(["content-type"]);
    expect(JSON.parse(String(init?.body)).tools).toBeUndefined();
    expect(String(init?.body)).not.toContain("evidence://");
  }
  expect(result.rows.map((r) => r.status)).toEqual([
    "answered",
    "overflow",
    "truncated",
    "refused",
    "invalid",
    "model_mismatch",
    "transport",
    "answered",
    "answered",
  ]);
  expect(result.rows[0]?.usage).toEqual({ prompt: 103, completion: 17, cached: 41 });
  expect(result.rows[7]?.usage).toBeNull();
  expect(result.rows[8]?.usage).toBeNull();
  expect(result.totals.every((t) => t.promptTokens === null)).toBe(true);
  expect(JSON.stringify(result)).not.toMatch(
    /private-data|example.invalid|wrong-model|synthetic-model|Ledger ceiling/,
  );
});

it("[context.evalblind] isolates shuffled messages from the key and scores withheld answers without invented usage", async () => {
  const root = await mkdtemp(join(tmpdir(), "context-blind-"));
  const directory = join(root, "blind");
  const key = directory + ".key.json";
  const file = join(root, "responses.json");
  const network = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", network);
  try {
    expect((await exportBlind(directory)).count).toBe(9);
    const jobs = await readdir(directory);
    expect(jobs.sort()).toEqual(Array.from({ length: 9 }, (_, i) => `0${i + 1}.json`));
    const responses: Record<string, unknown> = {};
    for (const job of jobs) {
      const raw = await readFile(join(directory, job), "utf8");
      expect(raw).not.toMatch(/evidence:\/\/|\b(full|compact|recall|seed|task|arm|expected)\b/i);
      const messages = JSON.parse(raw);
      expect(messages).toEqual([
        { role: "system", content: expect.any(String) },
        { role: "user", content: expect.any(String) },
      ]);
      const text = messages[1].content;
      responses[job.slice(0, 2)] = {
        currency: text.match(/settlement currency ([A-Z]{3})/)[1],
        ceiling: Number(text.match(/Ledger ceiling: (\d+)/)?.[1]) || null,
        fee: Number(text.match(/revised fee: (\d+)/)[1]),
      };
    }
    await writeFile(file, JSON.stringify(responses));
    const report = await scoreBlind(key, file);
    expect(report.mode).toBe("blind");
    expect(report.totals.map((r) => r.exact)).toEqual([3, 0, 3]);
    expect(report.rows.every((r) => r.usage === null && r.ms === null)).toBe(true);
    await writeFile(file, JSON.stringify({ "01": { refusal: true }, "02": "private-data" }));
    const partial = await scoreBlind(key, file);
    expect(partial.rows.map((r) => r.status)).toEqual([
      "refused",
      "invalid",
      ...Array(7).fill("missing"),
    ]);
    expect(JSON.stringify(partial)).not.toContain("private-data");
    await writeFile(file, JSON.stringify({ "10": null }));
    await expect(scoreBlind(key, file)).rejects.toThrow();
    const stale = JSON.parse(await readFile(key, "utf8"));
    stale.order[0].hash = "0".repeat(64);
    await writeFile(key, JSON.stringify(stale));
    await writeFile(file, JSON.stringify(responses));
    await expect(scoreBlind(key, file)).rejects.toThrow("Blind fixture mismatch");
    expect(network).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("[context.lookup] scopes autonomous queries to the synthetic archive and reports misses", async () => {
  const network = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", network);
  const found = await consult(0, 1, "ceiling:");
  expect(found).toMatchObject({ matched: true, excerpt: expect.stringContaining("74319") });
  expect(found.excerpt.length).toBeLessThanOrEqual(96);
  expect((await consult(1, 1, "no match [.*]")).matched).toBe(false);
  for (const [task, source, text] of [
    [3, 1, "x"],
    [0, -1, "x"],
    [1, 1, ""],
    [1, 1, "x".repeat(101)],
  ] as const) {
    await expect(consult(task, source, text)).rejects.toThrow();
  }
  expect(network).not.toHaveBeenCalled();
});
