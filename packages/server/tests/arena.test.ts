// SPDX-License-Identifier: Apache-2.0
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { planSpecSchema } from "@scrapyard/protocol";
import { expect, it } from "vitest";
import { createUnifiedPatch } from "../src/code-mutate/unified-diff.js";
import {
  blankUsage,
  bridge,
  endpoint,
  limits,
  meter,
  modelRequest,
  type OutputMode,
  outputModes,
} from "./arena/bridge.js";
import { cases } from "./arena/cases.js";
import { eventsFor } from "./arena/container.mjs";
import { inspectProtocol } from "./arena/probe.js";
import {
  gradeHidden,
  hiddenCases,
  hiddenSuite,
  inklingComparison,
  recoveryReceipt,
  recoveryReport,
  recoverySchedule,
} from "./arena/recovery.js";
import { completedResponse, syntheticRead } from "./arena/responses.js";
import { dockerArgs, grade, image, matches, submission } from "./arena/sandbox.js";
import {
  arms,
  effortReceipt,
  effortReport,
  effortSchedule,
  hash,
  outputReceipt,
  outputReport,
  outputSchedule,
  pass,
  report,
  retryPlan,
  retryReport,
  schedule,
  seeds,
  suite,
  type Trial,
  trialSchema,
} from "./arena/score.js";
import { fixedPlan, scrapyard } from "./arena/scrapyard.js";

const message = { model: "bench", messages: [{ role: "user", content: "synthetic" }] };
const counted = {
  prompt_tokens: 41,
  completion_tokens: 3,
  prompt_tokens_details: { cached_tokens: 9 },
};
const trials = (): Trial[] =>
  schedule().map(({ arm, seed, task }) => ({
    suite,
    arm,
    seed,
    model: hash("test"),
    task: task.id,
    ms: 101,
    tools: 2,
    errors: 0,
    final: true,
    changed: true,
    outside: false,
    failure: "none",
    grade: "pass",
    usage: { ...blankUsage(), requests: 1, receipts: 1, prompt: 10, completion: 4 },
  }));

it("[arena.matrix] balances every case and keeps long objectives intact across the plan gate", () => {
  expect(new Set(cases.map((c) => c.id)).size).toBe(12);
  expect(cases.reduce((n, c) => n + c.checks.length, 0)).toBe(52);
  expect(schedule()).toHaveLength(108);
  for (const c of cases) {
    expect(c.files).not.toEqual(c.control);
    expect(c.objective.length).toBeGreaterThan(200);
    expect(planSpecSchema.parse(fixedPlan(c.objective)).objective).toBe(c.objective);
    const positions = seeds.map((seed) =>
      schedule()
        .filter((row) => row.seed === seed && row.task === c)
        .map((row) => row.arm),
    );
    for (const i of [0, 1, 2]) expect(new Set(positions.map((p) => p[i]))).toEqual(new Set(arms));
  }
});
it("[arena.boundary] rejects public services, redirects in input, arbitrary model aliases and media", () => {
  expect(endpoint("http://127.0.0.1:8001/v1")).toContain("/v1");
  for (const base of [
    "https://example.org/v1",
    "http://127.0.0.1/v1?to=x",
    "http://127.0.0.1/v1/../v1",
    "http://127.0.0.1/v1/",
  ])
    expect(() => endpoint(base)).toThrow();
  const req = modelRequest(
    { ...message, temperature: 1, max_tokens: 64000, redirect: "external", stream: true },
    "fixed",
    18,
  );
  expect(req).toMatchObject({
    model: "fixed",
    seed: 18,
    max_tokens: 1024,
    stream_options: { include_usage: true },
    temperature: 0.15,
  });
  expect(req).not.toHaveProperty("redirect");
  expect(() => modelRequest({ ...message, model: "other" }, "fixed", 18)).toThrow();
  expect(() =>
    modelRequest(
      {
        ...message,
        messages: [
          {
            role: "user",
            content: [{ type: "image_url", image_url: { url: "https://example.org" } }],
          },
        ],
      },
      "fixed",
      18,
    ),
  ).toThrow();
});
it("[arena.bridge] shares the request ceiling across concurrent calls and never forwards client credentials", async () => {
  let calls = 0,
    unexpected = false;
  const backend = createServer((req, res) => {
    if (req.url === "/v1/models") {
      expect(req.headers.authorization).toBeUndefined();
      res.end(JSON.stringify({ data: [{ id: "test" }] }));
      return;
    }
    calls++;
    if (req.headers.authorization || req.url !== "/v1/chat/completions") unexpected = true;
    res.end(JSON.stringify({ usage: counted }));
  });
  backend.listen(0, "127.0.0.1");
  await once(backend, "listening");
  try {
    const address = backend.address();
    if (!address || typeof address === "string") throw Error("No port");
    const b = await bridge(`http://127.0.0.1:${address.port}/v1`, "test", 1, false);
    try {
      const send = (path: string) =>
        fetch(b.base + path, {
          method: "POST",
          headers: { authorization: "synthetic" },
          body: JSON.stringify(message),
        });
      expect((await send("/models")).status).toBe(400);
      const replies = await Promise.all(
        Array.from({ length: limits.requests + 1 }, () => send("/chat/completions")),
      );
      await Promise.all(replies.map((r) => r.text()));
      expect(replies.filter((r) => r.status === 403)).toHaveLength(1);
      expect(calls).toBe(limits.requests);
      expect(unexpected).toBe(false);
      expect(b.usage).toMatchObject({
        blocked: true,
        exhausted: true,
        requests: 8,
        receipts: 8,
        prompt: 328,
      });
    } finally {
      await b.close();
    }
  } finally {
    backend.closeAllConnections();
    backend.close();
  }
});
it("[arena.usage] counts streamed and plain receipts once and never invents missing usage", () => {
  const usage = blankUsage();
  const row = JSON.stringify({ choices: [{ finish_reason: "length" }], usage: counted });
  meter(row, false, usage);
  meter(`data: {"choices":[]}\r\n\r\ndata: ${row}\n\ndata: [DONE]\n`, true, usage);
  meter("data: [DONE]\n", true, usage);
  expect(usage).toMatchObject({ receipts: 2, prompt: 82, completion: 6, cached: 18, truncated: 2 });
  expect(() => meter(`data: ${row}\ndata: ${row}`, true, blankUsage())).toThrow("Ambiguous");
  expect(() =>
    meter(
      '{"usage":{"prompt_tokens":1,"completion_tokens":1,"prompt_tokens_details":{"cached_tokens":5}}}',
      false,
      blankUsage(),
    ),
  ).toThrow();
});
it("[arena.output.bridge] meters each reply before granting concurrent demand and fails closed without valid usage", async () => {
  const requests: Record<string, unknown>[] = [];
  const charges = [96, 4096, 4000, 1025, null];
  const backend = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({ data: [{ id: "fixture" }] }));
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    const used = charges.shift();
    res.end(
      JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: "done" } }],
        usage: used === null ? null : { ...counted, completion_tokens: used },
      }),
    );
  });
  backend.listen(0, "127.0.0.1");
  await once(backend, "listening");
  try {
    const address = backend.address();
    if (!address || typeof address === "string") throw Error("Missing address");
    const base = `http://127.0.0.1:${address.port}/v1`;
    const send = async (url: string, options: Record<string, unknown> = {}) => {
      const response = await fetch(`${url}/chat/completions`, {
        method: "POST",
        body: JSON.stringify({ ...message, max_tokens: 4096, ...options }),
      });
      await response.text();
      return response.status;
    };
    const b = await bridge(base, "fixture", 641, false, "omitted", "adaptive");
    try {
      expect(await send(b.base)).toBe(200);
      const results = await Promise.all(
        Array.from({ length: 3 }, () => send(b.base, { reasoning_effort: "none" })),
      );
      expect(results.sort()).toEqual([200, 200, 403]);
      expect(b.usage).toMatchObject({
        requests: 3,
        receipts: 3,
        completion: 8192,
        exhausted: true,
      });
      expect(requests.map((r) => r.max_tokens)).toEqual([4096, 4096, 4000]);
      expect(requests.map((r) => r.reasoning_effort)).toEqual([undefined, "none", "none"]);
      for (const r of requests) expect(r.chat_template_kwargs).toEqual({ enable_thinking: false });
      expect(b.calls[2]).toEqual({
        requested: 4096,
        effective: 4000,
        used: 4000,
        finish: "stop",
        effort: "none",
        prompt: 41,
        cached: 9,
      });
    } finally {
      await b.close();
    }
    for (const i of [3, 4]) {
      const fixed = await bridge(base, "fixture", 641, false, "omitted", "fixed");
      try {
        expect(await send(fixed.base)).toBe(502);
        expect(await send(fixed.base)).toBe(502);
        expect(requests[i]?.max_tokens).toBe(1024);
        expect(fixed.usage).toMatchObject({ requests: 1, receipts: 0, transport: true });
        expect(fixed.calls).toMatchObject([{ used: null, finish: "transport" }]);
      } finally {
        await fixed.close();
      }
    }
    expect(requests).toHaveLength(5);
  } finally {
    backend.closeAllConnections();
    backend.close();
  }
});

it("[arena.output.agent] makes the real agent aware of its ceiling and keeps effort omitted across truncation retries", async () => {
  for (const policy of outputModes) await scriptedEdit(policy);
  const c = cases[0];
  if (!c) throw Error("Missing case");
  const caps: number[] = [];
  const backend = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({ data: [{ id: "fixture" }] }));
      return;
    }
    let text = "";
    for await (const chunk of req) text += chunk;
    const payload = JSON.parse(text);
    caps.push(payload.max_tokens);
    res.end(
      JSON.stringify({
        choices: [{ finish_reason: "length", message: { content: "truncated" } }],
        usage: { ...counted, completion_tokens: payload.max_tokens },
      }),
    );
  });
  backend.listen(0, "127.0.0.1");
  await once(backend, "listening");
  try {
    const addr = backend.address();
    if (!addr || typeof addr === "string") throw Error("Missing port");
    for (const policy of outputModes) {
      const b = await bridge(
        `http://127.0.0.1:${addr.port}/v1`,
        "fixture",
        641,
        false,
        "omitted",
        policy,
      );
      try {
        const result = await scrapyard({ objective: c.objective, files: c.files }, b.base, policy);
        expect(result).toMatchObject({ failed: true, final: false, files: c.files, tools: 0 });
        expect(b.calls.map((r) => r.requested)).toEqual(
          policy === "fixed" ? [1024] : [1024, 2048, 4096],
        );
        expect(b.calls.every((r) => r.effort === "omitted" && r.finish === "length")).toBe(true);
        expect(b.usage.transport).toBe(false);
      } finally {
        await b.close();
      }
    }
    expect(caps).toEqual([1024, 1024, 2048, 4096]);
  } finally {
    backend.closeAllConnections();
    backend.close();
  }
});
it("[arena.isolation] keeps the independent grader outside the CLI sandbox and rejects changed scope", async () => {
  const cli = dockerArgs("a", { bridge: "/synthetic/relay", tools: "/synthetic/tools" });
  const grader = dockerArgs("b");
  for (const args of [cli, grader]) {
    expect(args).toEqual(
      expect.arrayContaining([
        "--network=none",
        "--read-only",
        "--cap-drop=ALL",
        "--pull=never",
        "--security-opt=no-new-privileges",
        image,
      ]),
    );
    expect(
      args
        .filter((a) => a.startsWith("type=bind"))
        .every((a) => a.startsWith("type=bind,readonly,")),
    ).toBe(true);
    expect(args.join(" ")).not.toMatch(/docker\.sock|\.env|\.git\b/);
  }
  expect(cli.join(" ")).not.toContain("/compiler");
  expect(grader.join(" ")).not.toMatch(/\/bridge|\/tools/);
  const c = cases.find((x) => x.id === "ranking");
  if (!c) throw Error("Missing fixture");
  expect(await grade(c, { ...c.files, "other.ts": "" })).toBe("scope");
  const output = c.checks.map(([arg, expected]) => [expected, arg]);
  expect(matches(c, output)).toBe(true);
  output[0] = [output[0]?.[0], []];
  expect(matches(c, output)).toBe(false);
  expect(
    submission.safeParse({
      files: { "../anything.ts": "x" },
      outside: false,
      failed: false,
      final: true,
      tools: 0,
      errors: 0,
    }).success,
  ).toBe(false);
});
it("[arena.pi] distinguishes tool stops and errors from a terminal assistant response", () => {
  const events = eventsFor(true);
  events.accept(JSON.stringify({ type: "tool_execution_end", isError: true }));
  events.accept(
    JSON.stringify({ type: "message_end", message: { role: "assistant", stopReason: "toolUse" } }),
  );
  expect(events.summary()).toEqual({ tools: 1, errors: 1, final: false, failed: false });
  events.accept(
    JSON.stringify({
      type: "message_end",
      message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] },
    }),
  );
  expect(events.summary().final).toBe(true);
  events.accept("invalid-event");
  expect(events.summary().failed).toBe(true);
});
it("[arena.opencode] records failed native file tools and only treats stop as terminal", () => {
  const events = eventsFor(false);
  events.accept(JSON.stringify({ type: "tool_use", part: { state: { status: "error" } } }));
  events.accept(JSON.stringify({ type: "step_finish", part: { reason: "tool-calls" } }));
  expect(events.summary()).toEqual({ tools: 1, errors: 1, failed: false, final: false });
  events.accept(JSON.stringify({ type: "step_finish", part: { reason: "stop" } }));
  expect(events.summary().final).toBe(true);
  events.accept(JSON.stringify({ type: "error" }));
  expect(events.summary().failed).toBe(true);
});
it("[arena.score] retains failures in costs, separates completion from artifact and rejects cherry-picking", () => {
  const rows = trials();
  const [a, b, c] = rows;
  if (!a || !b || !c) throw Error("Missing trials");
  a.final = false;
  b.grade = "behavior";
  c.usage.receipts = 0;
  expect(report(rows)).toMatchObject([
    {
      arm: "scrapyard",
      attempts: 36,
      solved: 35,
      verified: 36,
      falseCompletion: 0,
      tokensPerSolved: 14,
    },
    { arm: "pi", solved: 35, verified: 35, falseCompletion: 1 },
    { arm: "opencode", solved: 36, verified: 36, wins: 1, tokensPerSolved: null },
  ]);
  expect(pass({ ...b, grade: "pass", ms: limits.ms })).toBe(false);
  expect(pass({ ...b, grade: "pass", failure: "transport" })).toBe(false);
  expect(pass({ ...b, grade: "pass", outside: true })).toBe(false);
  expect(() => report(rows.slice(1))).toThrow("Incomplete");
  expect(() => report([b, ...rows.slice(1)])).toThrow("pairing");
  expect(() => report([{ ...a, model: hash("other") }, ...rows.slice(1)])).toThrow("Mixed");
  expect(() => report([{ ...a, usage: { ...a.usage, cached: 999 } }, ...rows.slice(1)])).toThrow(
    "counters",
  );
  expect(() => trialSchema.parse({ ...a, raw: "private" })).toThrow();
  expect(() =>
    trialSchema.parse({ ...a, usage: { ...a.usage, requestBody: "private" } }),
  ).toThrow();
});

it("[arena.probe] requires real file calls and credible metering in plain and streamed responses", () => {
  const call = { name: "read_file", arguments: JSON.stringify({ path: "index.ts" }) };
  const choice = { finish_reason: "tool_calls", message: { tool_calls: [{ function: call }] } };
  const plain = (usage: unknown) => JSON.stringify({ choices: [choice], usage });
  expect(inspectProtocol(plain(counted), false).ready).toBe(true);
  expect(
    inspectProtocol(plain({ ...counted, prompt_tokens: 181759, completion_tokens: 783 }), false)
      .ready,
  ).toBe(false);
  const text = JSON.stringify({
    choices: [{ finish_reason: "stop", message: { content: "done" } }],
    usage: counted,
  });
  expect(inspectProtocol(text, false)).toMatchObject({
    ready: false,
    nativeTool: false,
    counted: true,
  });
  const stream = [
    {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, function: { name: "read_file", arguments: '{"path":' } }],
          },
        },
      ],
    },
    {
      choices: [
        {
          delta: { tool_calls: [{ index: 0, function: { arguments: '"index.ts"}' } }] },
          finish_reason: "tool_calls",
        },
      ],
    },
  ]
    .map((v) => `data: ${JSON.stringify(v)}\r\n\r\n`)
    .join("");
  expect(inspectProtocol(stream, true)).toMatchObject({
    ready: false,
    nativeTool: true,
    prompt: null,
    completion: null,
  });
  expect(
    inspectProtocol(
      `${stream}data: ${JSON.stringify({ choices: [], usage: counted })}\n\ndata: [DONE]\n`,
      true,
    ).ready,
  ).toBe(true);
});

it("[arena.responses] accepts only a completed, metered call to the exact synthetic file", () => {
  const item = {
    type: "function_call",
    call_id: "abc",
    name: "read_file",
    arguments: JSON.stringify({ path: "index.ts" }),
  };
  const done = `data: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 4, output_tokens: 6 }, output: [item] } })}\n\n`;
  expect(syntheticRead(completedResponse(done).output)).toEqual(item);
  expect(() => syntheticRead([item, item])).toThrow();
  expect(() => syntheticRead([{ ...item, arguments: '{"path":"other.ts"}' }])).toThrow();
  expect(() => syntheticRead([{ ...item, name: "other" }])).toThrow();
  expect(() => completedResponse(done + done)).toThrow();
  expect(() => completedResponse(done.replace("response.completed", "response.failed"))).toThrow();
  expect(() => completedResponse(done.replace("output_tokens", "unmetered"))).toThrow();
});

it("[arena.scrapyard] exercises a full read and patch against a local stub without exposing the oracle", async () => {
  await scriptedEdit();
});
async function scriptedEdit(policy?: OutputMode) {
  const c = cases.find((item) => item.id === "offset");
  if (!c) throw Error("Missing case");
  const before = c.files["index.ts"],
    after = c.control["index.ts"];
  if (!before || !after) throw Error("Missing candidate");
  const calls = [
    { name: "filesystem__read_file", args: { path: "index.ts" } },
    {
      name: "apply_patch",
      args: {
        filePath: "index.ts",
        patch: createUnifiedPatch("a/index.ts", "b/index.ts", before, after),
      },
    },
  ];
  const offered: string[][] = [];
  const granted: number[] = [];
  let exposed = false;
  const backend = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({ data: [{ id: "fixture" }] }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString("utf8");
    if (
      text.includes(JSON.stringify(c.checks)) ||
      (!offered.length && text.includes(JSON.stringify(after)))
    )
      exposed = true;
    const request = JSON.parse(text);
    granted.push(request.max_tokens);
    offered.push(
      request.tools?.map((d: { function: { name: string } }) => d.function.name).sort() ?? [],
    );
    const call = calls.shift();
    const message = call
      ? {
          tool_calls: [
            {
              type: "function",
              id: call.name,
              function: { name: call.name, arguments: JSON.stringify(call.args) },
            },
          ],
        }
      : { content: "Finished." };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message, finish_reason: call ? "tool_calls" : "stop" }],
        usage: counted,
      }),
    );
  });
  backend.listen(0, "127.0.0.1");
  await once(backend, "listening");
  try {
    const addr = backend.address();
    if (!addr || typeof addr === "string") throw Error("Missing address");
    const b = await bridge(
      `http://127.0.0.1:${addr.port}/v1`,
      "fixture",
      641,
      false,
      "omitted",
      policy,
    );
    try {
      const result = await scrapyard({ files: c.files, objective: c.objective }, b.base, policy);
      expect(result).toEqual({
        final: true,
        failed: false,
        tools: 2,
        errors: 0,
        outside: false,
        files: c.control,
      });
      expect(b.usage).toMatchObject({ requests: 3, receipts: 3, blocked: false, transport: false });
      expect(granted).toEqual([1024, policy === "adaptive" ? 2048 : 1024, 1024]);
      expect(b.calls.map((c) => c.requested)).toEqual(policy ? granted : []);
      expect(offered).toEqual(
        Array.from({ length: 3 }, () => ["apply_patch", "filesystem__read_file"]),
      );
      expect(exposed).toBe(false);
    } finally {
      await b.close();
    }
  } finally {
    backend.closeAllConnections();
    backend.close();
  }
}

it("[arena.archive] reproduces the published 108 receipts and their full metering without a model", () => {
  const raw = readFileSync("docs/evidence/arena-v0.68.0.jsonl", "utf8");
  expect(hash(raw)).toBe("cbf3281557e6f59929f449cc22f20afc39e2a1a110ae8f81dba3fe869d7f5e2d");
  const table = report(
    raw
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line)),
  );
  expect(table).toMatchObject([
    {
      arm: "scrapyard",
      attempts: 36,
      solved: 36,
      requests: 114,
      receipts: 114,
      tokensPerSolved: 6095,
    },
    {
      arm: "pi",
      attempts: 36,
      solved: 35,
      requests: 119,
      receipts: 119,
      tokensPerSolved: 7043,
      falseCompletion: 1,
    },
    {
      arm: "opencode",
      attempts: 36,
      solved: 36,
      requests: 174,
      receipts: 174,
      tokensPerSolved: 16293,
    },
  ]);
});

it("[arena.effort] balances a single model's effort pairs and never pools them with agent rankings", () => {
  const req = modelRequest({ ...message, reasoning_effort: "high" }, "approved", 641);
  expect(req).not.toHaveProperty("reasoning_effort");
  expect(modelRequest(message, "approved", 641, "none")).toEqual({
    ...req,
    reasoning_effort: "none",
  });
  const scheduled = effortSchedule();
  expect(scheduled).toHaveLength(24);
  expect(scheduled.filter((v, i) => !(i % 2) && v.effort === "none")).toHaveLength(6);
  const sample = trials()[0];
  const rows = scheduled.map(({ effort, arm, task, seed }) =>
    effortReceipt.parse({
      experiment: "scrapyard-effort-1",
      effort,
      trial: { ...sample, arm, task: task.id, seed },
    }),
  );
  const first = rows[0];
  if (!first) throw Error("Missing effort trial");
  first.trial.grade = "behavior";
  expect(effortReport(rows)).toMatchObject([
    { effort: "omitted", attempts: 12, solved: 11, falseCompletion: 1 },
    { effort: "none", attempts: 12, solved: 12, wins: 1, losses: 0 },
  ]);
  expect(() => effortReport(rows.slice(1))).toThrow("Incomplete");
  expect(() => effortReport([first, ...rows.slice(0, -1)])).toThrow("pairing");
  expect(() =>
    effortReport([{ ...first, trial: { ...first.trial, model: hash("mixed") } }, ...rows.slice(1)]),
  ).toThrow("Mixed");
  expect(() =>
    effortReport([{ ...first, trial: { ...first.trial, arm: "pi" } }, ...rows.slice(1)]),
  ).toThrow("pairing");
  expect(() =>
    effortReport([
      { ...first, trial: { ...first.trial, usage: { ...first.trial.usage, cached: 999 } } },
      ...rows.slice(1),
    ]),
  ).toThrow("counters");
  expect(() => report(rows)).toThrow("Incomplete");
  expect(() => trialSchema.parse(first)).toThrow();
});

it("[arena.output.score] replays every grant and rejects tampered, reordered, mixed or incomplete output pairs", () => {
  const order = outputSchedule();
  expect(order).toHaveLength(24);
  expect(order.filter((r, i) => !(i % 2) && r.policy === "fixed")).toHaveLength(6);
  expect(order.every((r) => r.seed === 641 && r.arm === "scrapyard")).toBe(true);
  const sample = trials()[0];
  const rows = order.map(({ policy, arm, seed, task }) => {
    const read = {
      requested: 1024,
      effective: 1024,
      used: 4,
      prompt: 10,
      cached: 2,
      finish: "tool_calls",
      effort: "omitted",
    };
    const edit = policy === "fixed" ? 1024 : 2048;
    return outputReceipt.parse({
      experiment: "scrapyard-output-1",
      policy,
      calls: [read, { ...read, requested: edit, effective: edit }, { ...read, finish: "stop" }],
      trial: {
        ...sample,
        arm,
        seed,
        task: task.id,
        usage: { ...blankUsage(), requests: 3, receipts: 3, prompt: 30, completion: 12, cached: 6 },
      },
    });
  });
  const [first, second] = rows;
  if (!first || !second) throw Error("Missing paired fixture");
  first.trial.grade = "behavior";
  expect(outputReport(rows)).toMatchObject([
    { policy: "fixed", solved: 11, attempts: 12, completion: 144, enlarged: 0, falseCompletion: 1 },
    {
      policy: "adaptive",
      solved: 12,
      attempts: 12,
      wins: 1,
      losses: 0,
      enlarged: 12,
      tokensPerSolved: 42,
    },
  ]);
  expect(() => outputReport(rows.slice(1))).toThrow("Incomplete");
  expect(() => outputReport([second, first, ...rows.slice(2)])).toThrow("pairing");
  expect(() => effortReport(rows)).toThrow();
  expect(() => report(rows)).toThrow("Incomplete");
  const capped = structuredClone(second);
  capped.calls = [
    { requested: 1024, effective: 1024, used: 256, finish: "tool_calls" as const },
    { requested: 2048, effective: 2048, used: 2048, finish: "length" as const },
    { requested: 4096, effective: 4096, used: 4096, finish: "tool_calls" as const },
    { requested: 2048, effective: 1792, used: 1792, finish: "stop" as const },
  ].map((c) => ({ ...c, prompt: 10, cached: 2, effort: "omitted" }));
  Object.assign(capped.trial.usage, {
    requests: 4,
    receipts: 4,
    prompt: 40,
    completion: 8192,
    cached: 8,
    truncated: 1,
  });
  const replay = () => outputReport([first, capped, ...rows.slice(2)]);
  expect(replay()[1]).toMatchObject({ clipped: 1, truncated: 1 });
  const last = capped.calls.at(-1);
  if (!last) throw Error("Missing capped call");
  last.effective++;
  expect(replay).toThrow("allocation");
  for (const changes of [
    { arm: "pi" },
    { model: hash("wrong") },
    { seed: 859 },
    { failure: "budget" },
    { ms: 90000 },
    ...[
      { prompt: 1 },
      { receipts: 2 },
      { completion: 11 },
      { cached: 4 },
      { truncated: 1 },
      { exhausted: true },
      { transport: true },
    ].map((delta) => ({ usage: { ...first.trial.usage, ...delta } })),
  ]) {
    expect(() =>
      outputReport([{ ...first, trial: { ...first.trial, ...changes } }, ...rows.slice(1)]),
    ).toThrow();
  }
  for (const delta of [
    { requested: 1023 },
    { requested: 4096 },
    { effective: 1023 },
    { used: 1025 },
    { cached: 11 },
    { effort: "none" },
    { finish: "length" },
    { finish: "untrusted" },
    { text: "not allowed" },
  ]) {
    const calls = [{ ...first.calls[0], ...delta }, ...first.calls.slice(1)];
    expect(() => outputReport([{ ...first, calls }, ...rows.slice(1)])).toThrow();
  }
  const transport = {
    ...second,
    calls: [
      ...second.calls.slice(0, 2),
      { ...second.calls[2], used: null, prompt: null, cached: null, finish: "transport" },
    ],
    trial: {
      ...second.trial,
      final: false,
      failure: "transport",
      usage: {
        ...second.trial.usage,
        receipts: 2,
        prompt: 20,
        completion: 8,
        cached: 4,
        transport: true,
      },
    },
  };
  expect(outputReport([first, transport, ...rows.slice(2)])[1]).toMatchObject({
    solved: 11,
    verified: 12,
    transport: 1,
    tokensPerSolved: null,
  });
});

it("[arena.retry] retries only unchanged, fully metered truncations from the fixed suite and binds both receipts", () => {
  const original = trials();
  const eligible = original.find((r) => r.arm === "scrapyard");
  if (!eligible) throw Error("Missing synthetic case");
  const other = hash("other-model");
  expect(() => retryPlan(original, other)).toThrow("eligible");
  const good = { ...eligible, model: other };
  Object.assign(eligible, {
    changed: false,
    grade: "behavior",
    final: false,
    failure: "agent",
    usage: { ...eligible.usage, truncated: 1 },
  });
  expect(() => retryPlan(original, eligible.model)).toThrow("different");
  for (const change of [
    { outside: true, grade: "scope" },
    { changed: true },
    { errors: 1 },
    { final: true },
    { failure: "timeout" },
    { usage: { ...eligible.usage, receipts: 0 } },
    { usage: { ...eligible.usage, blocked: true } },
    { usage: { ...eligible.usage, transport: true } },
    { usage: { ...eligible.usage, exhausted: true } },
  ])
    expect(() =>
      retryPlan(
        original.map((r) => (r === eligible ? { ...r, ...change } : r)),
        other,
      ),
    ).toThrow("eligible");
  const plan = retryPlan(original, other);
  expect(plan.order).toHaveLength(1);
  expect(plan.order[0]?.task).toBe(cases[0]);
  const row = { experiment: "scrapyard-retry-1", source: plan.source, trial: good };
  expect(retryReport(original, [row])).toMatchObject({
    before: 35,
    retries: 1,
    recovered: 1,
    solved: 36,
    extraTokens: 14,
    totalTokens: 37 * 14,
  });
  const failed = {
    ...good,
    usage: { ...good.usage, transport: true, receipts: 0 },
    failure: "transport",
  };
  expect(retryReport(original, [{ ...row, trial: failed }])).toMatchObject({
    recovered: 0,
    solved: 35,
    extraTokens: null,
    tokensPerSolved: null,
  });
  expect(() => retryReport(original, [row, row])).toThrow("Incomplete");
  expect(() => retryReport(original, [{ ...row, source: hash("other-file") }])).toThrow("pairing");
  expect(() => retryReport(original, [{ ...row, trial: { ...good, seed: 1 } }])).toThrow("pairing");
  expect(() =>
    retryPlan(
      original.map((r) => (r === eligible ? { ...r, objective: "arbitrary" } : r)),
      other,
    ),
  ).toThrow();
  expect(() => effortReport([row])).toThrow("Incomplete");
});

it("[arena.recovery.matrix] keeps each unseen check outside the legacy suite and reuses only the public workspaces", async () => {
  const order = recoverySchedule();
  expect(order.map(({ seed, task }) => [seed, task.id])).toEqual(
    seeds.flatMap((seed) => cases.map((c) => [seed, c.id])),
  );
  expect(order.every((r) => r.arm === "scrapyard" && r.policy === "adaptive")).toBe(true);
  expect(cases.flatMap(hiddenCases).map((c) => c.id)).toEqual([
    "escapes-1",
    "escapes-2",
    "dedent-1",
    "dedent-2",
    "revision-1",
    "revision-2",
  ]);
  for (const task of cases) {
    const extra = hiddenCases(task);
    const inputs = task.checks.map(([input]) => input);
    for (const c of extra) {
      expect(c.checks).toHaveLength(1);
      expect(c.files).toBe(task.files);
      expect(c.control).toBe(task.control);
      expect(c.objective).toEqual(task.objective);
      const test = c.checks[0];
      if (!test) throw Error("Missing extra check");
      const [input, expected] = test;
      expect(inputs).not.toContainEqual(input);
      inputs.push(input);
      expect(matches(c, [[expected, input]])).toBe(true);
      const broken = Array.isArray(input)
        ? input.filter((line) => line.includes("="))
        : task.id === "escapes"
          ? String(input).split(",")
          : String(input).trim();
      expect(matches(c, [[broken, input]])).toBe(false);
    }
    expect(await gradeHidden(task, undefined, false)).toEqual(
      extra.map(({ id }) => ({ id, grade: "missing" })),
    );
    expect(await gradeHidden(task, task.files, true)).toEqual(
      extra.map(({ id }) => ({ id, grade: "scope" })),
    );
  }
  expect(cases.flatMap((c) => c.checks)).toHaveLength(52);
});

it("[arena.recovery.score] separates the original grade, unseen behavior and historical comparisons, and rejects clipped calls", () => {
  const sample = trials()[0];
  const rows = recoverySchedule().map(({ task, seed, arm, policy }) => {
    const call = {
      requested: 1024,
      effective: 1024,
      used: 4,
      prompt: 10,
      cached: 1,
      effort: "omitted",
    };
    return recoveryReceipt.parse({
      experiment: "scrapyard-recovery-1",
      policy,
      hiddenSuite,
      hidden: hiddenCases(task).map(({ id }) => ({ id, grade: "pass" })),
      calls: [
        { ...call, finish: "tool_calls" },
        { ...call, finish: "stop" },
      ],
      trial: {
        ...sample,
        task: task.id,
        seed,
        arm,
        tools: 1,
        usage: { ...blankUsage(), requests: 2, receipts: 2, prompt: 20, cached: 2, completion: 8 },
      },
    });
  });
  const [first, second] = rows;
  if (!first || !second?.hidden[0]) throw Error("Missing recovery fixture");
  second.hidden[0].grade = "behavior";
  expect(recoveryReport(rows)).toMatchObject({
    attempts: 36,
    solved: 36,
    verified: 36,
    hiddenChecks: 18,
    hiddenPassed: 17,
    hiddenTasks: 9,
    hiddenVerified: 8,
    solvedWithHidden: 35,
    clipped: 0,
  });
  expect(() => recoveryReport(rows.slice(1))).toThrow("Incomplete");
  expect(() => recoveryReport([second, first, ...rows.slice(2)])).toThrow("pairing");
  expect(() =>
    recoveryReport([
      { ...first, trial: { ...first.trial, model: hash("mixed") } },
      ...rows.slice(1),
    ]),
  ).toThrow("Mixed");
  for (const changes of [
    { hidden: [] },
    { hidden: [...second.hidden].reverse() },
    { hiddenSuite: hash("wrong") },
    { policy: "fixed" },
    { experiment: "scrapyard-output-1" },
  ]) {
    expect(() => recoveryReport([first, { ...second, ...changes }, ...rows.slice(2)])).toThrow();
  }
  expect(() => outputReceipt.parse(first)).toThrow();
  expect(() => trialSchema.parse(first)).toThrow();
  const archive = readFileSync("docs/evidence/arena-inkling-v0.69.0.jsonl", "utf8");
  expect(inklingComparison(rows, archive)).toBeUndefined();
  expect(() => inklingComparison(rows, `${archive}\n`)).toThrow("historical");
  const model = trialSchema.parse(JSON.parse(archive.split("\n")[0] ?? "")).model;
  const compare = inklingComparison(
    rows.map((r) => ({ ...r, trial: { ...r.trial, model } })),
    archive,
  );
  expect(compare).toHaveLength(36);
  expect(compare?.filter((r) => r.before)).toHaveLength(29);
  expect(compare?.filter((r) => r.after)).toHaveLength(36);
  const calls = [
    [1024, 1024, "length"],
    [2048, 2048, "length"],
    [4096, 4096, "tool_calls"],
    [2048, 1024, "stop"],
  ].map(([requested, effective, finish]) => ({
    requested,
    effective,
    used: effective,
    finish,
    prompt: 10,
    cached: 1,
    effort: "omitted",
  }));
  const usage = {
    ...blankUsage(),
    requests: 4,
    receipts: 4,
    completion: 8192,
    prompt: 40,
    cached: 4,
    truncated: 2,
  };
  const clipped = { ...first, calls, trial: { ...first.trial, usage } };
  expect(() => recoveryReport([clipped, ...rows.slice(1)])).toThrow("recovery allocation");
});

it("[arena.recovery] reproduces supervised second attempts without changing the initial ranking", () => {
  const original = readFileSync("docs/evidence/arena-inkling-v0.69.0.jsonl", "utf8");
  const attempts = readFileSync("docs/evidence/arena-retry-glimmer-v0.69.0.jsonl", "utf8");
  expect(hash(attempts)).toBe("cdb3e9e0ccd9afeb5e895016558717de6820cb2dc992708c69fdb47dac4ec6c3");
  const parse = (s: string) =>
    s
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
  expect(retryReport(parse(original), parse(attempts))).toEqual({
    tasks: 36,
    before: 29,
    retries: 7,
    recovered: 7,
    solved: 36,
    extraTokens: 51415,
    extraMs: 47936,
    totalTokens: 394881,
    tokensPerSolved: 10969,
  });
});

it("[arena.native] checks the native Inkling comparison and both paired effort archives offline", () => {
  for (const { path, digest, expected } of [
    {
      path: "docs/evidence/arena-inkling-v0.69.0.jsonl",
      digest: "a949bffca6a443f29b329930a58bd54da867f897bee2c3268a682ab5a14d753e",
      expected: [
        {
          arm: "scrapyard",
          attempts: 36,
          solved: 29,
          verified: 29,
          requests: 209,
          receipts: 209,
          truncated: 21,
          tokensPerSolved: 11844,
        },
        {
          arm: "pi",
          attempts: 36,
          solved: 33,
          verified: 33,
          requests: 145,
          receipts: 145,
          truncated: 3,
          tokensPerSolved: 7636,
        },
        {
          arm: "opencode",
          attempts: 36,
          solved: 31,
          verified: 32,
          requests: 182,
          receipts: 179,
          truncated: 1,
          tokensPerSolved: null,
        },
      ],
    },
    {
      path: "docs/evidence/arena-effort-glimmer-v0.69.0.jsonl",
      digest: "88f386812295589f1cefa1c29f92319e81d561685d31e74b74735643054c8521",
      expected: [
        {
          effort: "omitted",
          attempts: 12,
          solved: 12,
          verified: 12,
          requests: 36,
          receipts: 36,
          truncated: 0,
          tokensPerSolved: 5667,
        },
        {
          effort: "none",
          attempts: 12,
          solved: 10,
          verified: 10,
          requests: 51,
          receipts: 51,
          truncated: 6,
          tokensPerSolved: 11082,
        },
      ],
    },
    {
      path: "docs/evidence/arena-effort-inkling-v0.69.0.jsonl",
      digest: "b916aa1bef9e7c5d763080408d2c5904dc28ede4fe435ed86dc97d7f41b34f24",
      expected: [
        {
          effort: "omitted",
          attempts: 12,
          solved: 9,
          verified: 9,
          requests: 67,
          receipts: 67,
          truncated: 9,
          tokensPerSolved: 12274,
        },
        {
          effort: "none",
          attempts: 12,
          solved: 10,
          verified: 10,
          requests: 62,
          receipts: 62,
          truncated: 6,
          tokensPerSolved: 10149,
        },
      ],
    },
  ]) {
    const raw = readFileSync(path, "utf8");
    expect(hash(raw)).toBe(digest);
    const score = path.includes("effort-") ? effortReport : report;
    expect(
      score(
        raw
          .trimEnd()
          .split("\n")
          .map((s) => JSON.parse(s)),
      ),
    ).toMatchObject(expected);
  }
});

it("[arena.recovery.archive] preserves the first delivery shortfall and the independent three-seed outcomes", () => {
  function read(name: string, digest: string) {
    const text = readFileSync("docs/evidence/arena-" + name + "-v0.70.0.jsonl", "utf8");
    expect(hash(text)).toBe(digest);
    return text
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown);
  }
  const input = read(
    "output-inkling",
    "64836bfd45971a92c0691ccf1a6d28a0942e49b85e54d25582f9f02a0e9b3f35",
  );
  expect(outputReport(input)).toMatchObject([
    { solved: 11, verified: 11, clipped: 0 },
    { solved: 11, verified: 12, clipped: 2, exhausted: 1 },
  ]);
  const last = input.map((row) => outputReceipt.parse(row)).find((x) => x.trial.usage.exhausted);
  expect(last?.calls.at(-1)).toMatchObject({
    requested: 1024,
    effective: 92,
    used: 92,
    finish: "length",
  });
  expect(
    outputReport(
      read("output-glimmer", "9328e648d229bfcc5a5f72cfb04a0b43ae770eb492137ad1df52dc5049bfd771"),
    ),
  ).toMatchObject([{ solved: 12 }, { solved: 11, falseCompletion: 1 }]);
  const ink = read(
    "recovery-inkling",
    "69f39ab7b75d92aa7a1a2d499d88577f1a66e4b9a63a71dc6ad1d897851c3ed3",
  );
  const glim = read(
    "recovery-glimmer",
    "95f6940354136f4eb45eacc793b15c48967341e2f7bdf8441171db939f79fd18",
  );
  expect(recoveryReport(ink)).toMatchObject({
    solved: 36,
    verified: 36,
    truncated: 3,
    hiddenPassed: 18,
    clipped: 0,
    toolErrors: 1,
  });
  expect(recoveryReport(glim)).toMatchObject({
    solved: 35,
    falseCompletion: 1,
    truncated: 0,
    hiddenPassed: 17,
    clipped: 0,
    toolErrors: 2,
  });
  const previous = readFileSync("docs/evidence/arena-inkling-v0.69.0.jsonl", "utf8");
  const pairs = inklingComparison(ink, previous);
  expect(pairs?.filter((row) => !row.before && row.after)).toHaveLength(7);
  expect(pairs?.filter((row) => row.before && !row.after)).toHaveLength(0);
  expect(inklingComparison(glim, previous)).toBeUndefined();
});
