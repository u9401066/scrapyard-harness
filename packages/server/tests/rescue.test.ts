// SPDX-License-Identifier: Apache-2.0
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { expect, it } from "vitest";
import { blankUsage, bridge } from "./arena/bridge.js";
import { cases } from "./arena/cases.js";
import { checkRescueModels, rescuePlan, rescueReceipt, rescueReport } from "./arena/rescue.js";
import { hash, outputReceipt, pass, suite } from "./arena/score.js";

function fixtures(full = false) {
  const plan = rescuePlan(full);
  const call = {
    requested: 1024,
    effective: 1024,
    used: 3,
    prompt: 8,
    cached: 2,
    effort: "omitted",
  };
  return plan.steps.map(({ arm, seed, task, policy, variant }) => {
    const success = variant === "glimmer" || (variant === "minimal" && seed === 641);
    return rescueReceipt.parse({
      ...plan.metadata,
      policy,
      variant,
      calls: [
        { ...call, finish: "tool_calls" },
        { ...call, finish: success ? "stop" : "length" },
      ],
      trial: {
        arm,
        seed,
        suite,
        task: task.id,
        model: variant === "glimmer" ? plan.glimmer : plan.primary,
        final: success,
        changed: success,
        grade: success ? "pass" : "behavior",
        outside: false,
        tools: 1,
        errors: 0,
        ms: 20,
        failure: success ? "none" : "agent",
        usage: {
          ...blankUsage(),
          requests: 2,
          receipts: 2,
          prompt: 16,
          completion: 6,
          cached: 4,
          truncated: success ? 0 : 1,
        },
      },
    });
  });
}

it("[arena.rescue.matrix] pins the original failures and rotates the three arms without importing any model history", () => {
  const plan = rescuePlan();
  expect(plan.original).toHaveLength(36);
  expect(plan.original.filter(pass)).toHaveLength(29);
  expect(plan.steps).toHaveLength(21);
  expect(() => rescuePlan(false, "untrusted")).toThrow("source");
  expect(() => checkRescueModels(plan, "invalid", "other")).toThrow("identities");
  const first: string[] = [];
  for (const [i, trial] of plan.original.filter((r) => !pass(r)).entries()) {
    const group = plan.steps.slice(i * 3, i * 3 + 3);
    first.push(group[0]?.variant ?? "");
    expect(new Set(group.map((r) => r.variant))).toEqual(new Set(["repeat", "minimal", "glimmer"]));
    const original = cases.find((c) => c.id === trial.task);
    if (!original) throw Error("Missing public case");
    for (const step of group) {
      expect(step).toMatchObject({ arm: "scrapyard", seed: trial.seed, policy: "fixed" });
      expect(step.task.files).toBe(original.files);
      expect(step.task.checks).toBe(original.checks);
      if (step.variant === "minimal") {
        expect(step.task.objective.startsWith(original.objective)).toBe(true);
        expect(step.task.objective).toContain("smallest correct unified diff");
      } else expect(step.task).toBe(original);
    }
  }
  expect(first).toEqual(["repeat", "minimal", "glimmer", "repeat", "minimal", "glimmer", "repeat"]);
});

it("[arena.rescue.score] accounts for all attempts and leaves unknown prices or zero recoveries undefined", () => {
  const rows = fixtures();
  const rates = [1, 2, 5, 10];
  const scored = rescueReport(rows, rates);
  expect(scored).toMatchObject([
    {
      variant: "repeat",
      before: 29,
      attempts: 7,
      recovered: 0,
      solved: 29,
      truncated: 7,
      extraTokens: 154,
      extraMs: 140,
      extraCost: 196 / 1e6,
      tokensPerRecovered: null,
      msPerRecovered: null,
      costPerRecovered: null,
    },
    {
      variant: "minimal",
      before: 29,
      recovered: 3,
      solved: 32,
      wins: 3,
      losses: 0,
      extraTokens: 154,
      msPerRecovered: 47,
      tokensPerRecovered: 51,
    },
    {
      variant: "glimmer",
      before: 29,
      recovered: 7,
      solved: 36,
      wins: 7,
      losses: 0,
      extraTokens: 154,
      extraCost: 980 / 1e6,
      msPerRecovered: 20,
      tokensPerRecovered: 22,
    },
  ]);
  expect(rescueReport(rows)[2]).toMatchObject({
    extraCost: null,
    costPerRecovered: null,
    totalCost: null,
  });
  expect(() => rescueReport(rows, [0, 1, -2, 3])).toThrow();
  expect(() => rescueReport(rows, [0, 1])).toThrow();
  const [a, b] = rows;
  if (!a || !b) throw Error("Missing fixture");
  expect(() => outputReceipt.parse(a)).toThrow();
  expect(() => rescueReport(rows.slice(1))).toThrow("Incomplete");
  expect(() => rescueReport([b, a, ...rows.slice(2)])).toThrow("pairing");
  for (const change of [
    { variant: "glimmer" },
    { source: hash("other") },
    { policy: "adaptive" },
    { trial: { ...a.trial, model: hash("other") } },
    { trial: { ...a.trial, seed: 42 } },
    { trial: { ...a.trial, task: "other" } },
    { trial: { ...a.trial, usage: { ...a.trial.usage, prompt: 1024 } } },
    { calls: a.calls.map((c) => ({ ...c, requested: 512, effective: 512 })) },
    { calls: a.calls.map((c) => ({ ...c, raw: "synthetic-secret" })) },
  ])
    expect(() => rescueReport([{ ...a, ...change }, ...rows.slice(1)])).toThrow();
  const lost = {
    ...b,
    calls: [
      b.calls[0],
      { ...b.calls[1], finish: "transport", used: null, prompt: null, cached: null },
    ],
    trial: {
      ...b.trial,
      final: false,
      failure: "transport",
      usage: {
        ...b.trial.usage,
        transport: true,
        receipts: 1,
        prompt: 8,
        completion: 3,
        cached: 2,
      },
    },
  };
  expect(rescueReport([a, lost, ...rows.slice(2)], rates)[1]).toMatchObject({
    transport: 1,
    recovered: 2,
    verified: 3,
    extraTokens: null,
    totalTokens: null,
    extraCost: null,
    costPerRecovered: null,
    msPerRecovered: 70,
  });
});

it("[arena.rescue.full] separates the same-cap Glimmer reference from the selected seven", () => {
  const all = fixtures(true);
  expect(all).toHaveLength(36);
  expect(new Set(all.map((r) => [r.trial.seed, r.trial.task].join("/"))).size).toBe(36);
  expect(rescueReport(all)).toMatchObject([
    { variant: "glimmer-full", attempts: 36, solved: 36, clipped: 0, totalCost: null },
  ]);
  expect(() => rescueReport(all.slice(0, 21))).toThrow("Incomplete");
  expect(() => rescueReport([...fixtures(), ...all.slice(21)])).toThrow("Incomplete");
});

it("[arena.rescue.boundary] checks native identity before each request and blocks a mid-run router change", async () => {
  let catalog = 0,
    completions = 0;
  const backend = createServer((req, res) => {
    req.resume();
    if (req.url === "/v1/models") {
      catalog++;
      res.end(
        JSON.stringify({ data: [{ id: "fixture" }, ...(catalog > 1 ? [{ id: "agent" }] : [])] }),
      );
      return;
    }
    completions++;
    res.end(
      JSON.stringify({
        choices: [{ finish_reason: "stop" }],
        usage: { prompt_tokens: 9, completion_tokens: 3 },
      }),
    );
  });
  backend.listen(0, "127.0.0.1");
  await once(backend, "listening");
  try {
    const addr = backend.address();
    if (!addr || typeof addr === "string") throw Error("No loopback fixture");
    const b = await bridge(
      `http://127.0.0.1:${addr.port}/v1`,
      "fixture",
      641,
      false,
      "omitted",
      "fixed",
      true,
    );
    try {
      const send = async () => {
        const res = await fetch(`${b.base}/chat/completions`, {
          method: "POST",
          body: JSON.stringify({
            model: "bench",
            messages: [{ role: "user", content: "synthetic" }],
            max_tokens: 1024,
          }),
        });
        await res.text();
        return res.status;
      };
      expect(await send()).toBe(200);
      expect(await send()).toBe(502);
      expect(await send()).toBe(502);
      expect(catalog).toBe(2);
      expect(completions).toBe(1);
      expect(b.usage).toMatchObject({ blocked: true, transport: true, requests: 2, receipts: 1 });
    } finally {
      await b.close();
    }
  } finally {
    backend.closeAllConnections();
    backend.close();
  }
});

it("[arena.rescue.archive] replays seven failed seeds with transport losses included", () => {
  const rows = readFileSync("docs/evidence/arena-rescue-v0.72.0.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  expect(rescueReport(rows)).toMatchObject([
    { variant: "repeat", recovered: 2, transport: 2, extraTokens: null },
    { variant: "minimal", recovered: 2, transport: 3, extraTokens: null },
    { variant: "glimmer", recovered: 6, transport: 0, extraTokens: 58491, extraMs: 89583 },
  ]);
});
it("[arena.rescue.complete] evaluates all 36 fresh attempts separately from the retry cohort", () => {
  const input = readFileSync("docs/evidence/arena-rescue-full-glimmer-v0.74.0.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  expect(rescueReport(input)).toMatchObject([
    {
      attempts: 36,
      solved: 35,
      falseCompletion: 1,
      requests: 133,
      receipts: 133,
      completion: 19962,
      prompt: 245610,
    },
  ]);
});
