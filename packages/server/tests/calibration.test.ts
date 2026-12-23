// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import {
  calibrationBody,
  calibrationReceipt,
  calibrationReport,
  calibrationSchedule,
  calibrationSuite,
  calibrationTrials,
  inspectCalibration,
} from "./arena/calibration.js";

afterEach(() => vi.unstubAllGlobals());

const privateValue = "synthetic-private-marker";
const usage = { prompt_tokens: 20, completion_tokens: 8 };
const native = {
  id: privateValue,
  type: "function",
  function: { name: "read_file", arguments: JSON.stringify({ path: "index.ts" }) },
};
const plain = (text = "", calls: unknown[] = [native], finish = "tool_calls") =>
  JSON.stringify({
    choices: [{ index: 0, finish_reason: finish, message: { content: text, tool_calls: calls } }],
    usage,
  });
const events = (rows: unknown[]) =>
  [...rows.map((r) => `data: ${JSON.stringify(r)}`), "data: [DONE]"].join("\r\n\r\n");
const chunk = (tool: unknown) => ({ choices: [{ index: 0, delta: { tool_calls: [tool] } }] });
const stream = events([
  chunk({
    index: 0,
    id: privateValue,
    type: "function",
    function: { name: "read_", arguments: '{"path":' },
  }),
  chunk({ index: 0, function: { name: "file", arguments: '"index.ts"}' } }),
  { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  { choices: [], usage },
]);
function receipts() {
  return calibrationSchedule().map((step) =>
    calibrationReceipt.parse({
      experiment: "scrapyard-calibration-1",
      suite: calibrationSuite,
      model: "a".repeat(64),
      ...step,
      ms: step.seed,
      ...inspectCalibration(step.stream ? stream : plain(), step.stream),
    }),
  );
}

it("[arena.calibration.matrix] pairs all three seeds across the eight declared conditions without changing the synthetic task", () => {
  const rows = calibrationSchedule();
  expect(rows).toHaveLength(24);
  expect(new Set(rows.map((r) => JSON.stringify(r))).size).toBe(24);
  expect(new Set(rows.map((r) => r.seed))).toEqual(new Set([641, 859, 1061]));
  for (const choice of ["auto", "required"])
    for (const stream of [true, false]) {
      const first = rows.filter(
        (r, i) => i % 2 === 0 && r.choice === choice && r.stream === stream,
      );
      expect(new Set(first.map((r) => r.effort))).toEqual(new Set(["none", "omitted"]));
    }
  for (const [i, step] of rows.entries()) {
    const body = calibrationBody(step, "fixture");
    expect(body).toMatchObject({
      model: "fixture",
      max_tokens: 256,
      temperature: 0.15,
      seed: step.seed,
      stream: step.stream,
      chat_template_kwargs: { enable_thinking: false },
      tool_choice: step.choice,
      tools: [{ type: "function", function: { name: "read_file" } }],
    });
    expect(Object.hasOwn(body, "reasoning_effort")).toBe(step.effort === "none");
    expect(body.stream_options).toEqual(step.stream ? { include_usage: true } : undefined);
    if (i % 2 === 0) {
      const pair = rows[i + 1];
      expect(pair).toEqual({ ...step, effort: step.effort === "none" ? "omitted" : "none" });
    }
  }
});

it("[arena.calibration.protocol] validates one native call, fragmented SSE, XML, metering and terminal frames", () => {
  const accepted = { outcome: "native", usage: { prompt: 20, completion: 8 } };
  expect(inspectCalibration(plain(), false)).toEqual(accepted);
  expect(inspectCalibration(stream, true)).toEqual(accepted);
  expect(inspectCalibration(plain("<tool_call>bad</tool_call>"), false).outcome).toBe("xml");
  expect(
    inspectCalibration(
      events([
        { choices: [{ delta: { content: "<tool_" } }] },
        { choices: [{ delta: { content: "call>bad</tool_call>" }, finish_reason: "stop" }], usage },
      ]),
      true,
    ).outcome,
  ).toBe("xml");
  for (const invalid of [
    plain("", [native, native]),
    plain("", [{ ...native, type: "external" }]),
    plain().replace("index.ts", "secret.ts"),
    plain().replace("read_file", "write_file"),
    plain("read_file", [], "stop"),
  ])
    expect(inspectCalibration(invalid, false).outcome).toBe("invalid");
  expect(inspectCalibration(plain("", [], "length"), false).outcome).toBe("length");
  expect(inspectCalibration(stream.replace("data: [DONE]", ""), true).outcome).toBe("malformed");
  expect(
    inspectCalibration(stream.replace("data: [DONE]", events([{ choices: [], usage }])), true)
      .outcome,
  ).toBe("malformed");
  expect(
    inspectCalibration(plain().replace('"completion_tokens":8', '"completion_tokens":257'), false),
  ).toEqual({ outcome: "native", usage: null });
  expect(
    inspectCalibration(
      events([{ choices: [{ delta: { tool_calls: [native] }, finish_reason: "tool_calls" }] }]),
      true,
    ),
  ).toEqual({ outcome: "native", usage: null });
  expect(inspectCalibration(privateValue, false)).toEqual({ outcome: "malformed", usage: null });
  expect(inspectCalibration("x".repeat(1048577), false).outcome).toBe("oversize");
});

it("[arena.calibration.score] requires repeatable paired gains in both transports and never upgrades on forced calls alone", () => {
  const rows = receipts();
  const [first, second] = rows;
  if (!first || !second) throw Error("Missing fixture");
  const baseline = calibrationReport(rows);
  expect(baseline.recommendation).toBe("keep-default");
  expect(baseline.groups).toHaveLength(8);
  for (const g of baseline.groups)
    expect(g).toMatchObject({
      attempts: 3,
      ready: 3,
      measured: 3,
      xml: 0,
      errors: 0,
      wins: 0,
      losses: 0,
      prompt: 60,
      completion: 24,
      medianMs: 859,
      p95Ms: 1061,
    });
  expect(() => calibrationReport(rows.slice(1))).toThrow("Incomplete");
  expect(() => calibrationReport([second, first, ...rows.slice(2)])).toThrow("pairing");
  for (const changes of [
    { model: "b".repeat(64) },
    { suite: "b".repeat(64) },
    { seed: 123 },
    { ms: -1 },
    { outcome: "timeout" },
    { privateValue },
    { usage: { prompt: 10, completion: 1, privateValue } },
  ])
    expect(() => calibrationReport([{ ...first, ...changes }, ...rows.slice(1)])).toThrow();
  const changed = rows.filter((r) => r.choice === "auto" && r.effort === "omitted");
  for (const r of changed) if (r.seed === 641) r.outcome = "xml";
  expect(calibrationReport(rows).recommendation).toBe("inconclusive");
  for (const r of changed) if (r.seed === 859) r.outcome = "invalid";
  const result = calibrationReport(rows);
  expect(result.recommendation).toBe("review-none");
  expect(result.groups.find((g) => g.choice === "auto" && g.effort === "none")?.wins).toBe(2);
  first.outcome = "timeout";
  first.usage = null;
  const failed = calibrationReport(rows);
  expect(failed.recommendation).toBe("inconclusive");
  expect(failed.groups[0]).toMatchObject({
    timeouts: 1,
    errors: 1,
    measured: 2,
    prompt: null,
    completion: null,
  });
  for (const row of rows) if (row.choice === "auto") row.outcome = "invalid";
  expect(calibrationReport(rows).recommendation).toBe("inconclusive");
});

it("[arena.calibration.privacy] emits only safe receipts and stops at the native inference boundary", async () => {
  const base = "http://127.0.0.1:12345/v1";
  const requests: unknown[] = [];
  let delegated = false;
  const fake = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/models")) return Response.json({ data: [{ id: privateValue }] });
    const body = JSON.parse(String(init.body));
    requests.push(body);
    if (delegated) return new Response(privateValue, { headers: { "x-router-agent": "present" } });
    if (requests.length === 1) return new Response(privateValue, { status: 400 });
    if (requests.length === 2) throw Error(privateValue);
    return new Response(body.stream ? stream : plain());
  });
  vi.stubGlobal("fetch", fake);
  await expect(calibrationTrials("https://example.org/v1", privateValue).next()).rejects.toThrow(
    "Blocked",
  );
  await expect(calibrationTrials(base, "agent").next()).rejects.toThrow();
  expect(fake).not.toHaveBeenCalled();
  const rows = [];
  for await (const row of calibrationTrials(base, privateValue)) rows.push(row);
  expect(rows).toHaveLength(24);
  expect(fake.mock.calls.filter(([url]) => url.endsWith("/models"))).toHaveLength(24);
  expect(rows.slice(0, 2).map((r) => r.outcome)).toEqual(["http", "transport"]);
  expect(calibrationReport(rows).recommendation).toBe("inconclusive");
  expect(requests).toEqual(
    calibrationSchedule().map((step) => calibrationBody(step, privateValue)),
  );
  expect(JSON.stringify(rows)).not.toMatch(
    /synthetic-private-marker|127\.0|index\.ts|read_file|tool_calls|headers|messages|arguments/,
  );
  delegated = true;
  const guarded = calibrationTrials(base, privateValue);
  expect((await guarded.next()).value).toMatchObject({ outcome: "boundary", usage: null });
  await expect(guarded.next()).rejects.toThrow("boundary");
  expect(requests).toHaveLength(25);
});

it("[arena.calibration.archive] keeps missing usage and first timeouts in the published pairs", () => {
  for (const [model, valid, missing] of [
    ["inkling", 24, 0],
    ["glimmer", 20, 4],
  ] as const) {
    const rows = readFileSync("docs/evidence/arena-calibration-" + model + "-v0.71.0.jsonl", "utf8")
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
    const report = calibrationReport(rows);
    expect(report.groups.reduce((s, r) => s + r.ready, 0)).toBe(valid);
    expect(report.groups.reduce((s, r) => s + r.timeouts, 0)).toBe(missing);
    expect(report.groups.filter((r) => r.prompt === null)).toHaveLength(missing);
    expect(report.recommendation).toBe(missing ? "inconclusive" : "keep-default");
  }
});
