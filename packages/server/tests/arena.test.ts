// SPDX-License-Identifier: Apache-2.0
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { planSpecSchema } from "@scrapyard/protocol";
import { expect, it } from "vitest";
import { createUnifiedPatch } from "../src/code-mutate/unified-diff.js";
import { blankUsage, bridge, endpoint, limits, meter, modelRequest } from "./arena/bridge.js";
import { cases } from "./arena/cases.js";
import { eventsFor } from "./arena/container.mjs";
import { inspectProtocol } from "./arena/probe.js";
import { completedResponse, syntheticRead } from "./arena/responses.js";
import { dockerArgs, grade, image, matches, submission } from "./arena/sandbox.js";
import {
  arms,
  hash,
  pass,
  report,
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
  let exposed = false;
  const backend = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString("utf8");
    if (
      text.includes(JSON.stringify(c.checks)) ||
      (!offered.length && text.includes(JSON.stringify(after)))
    )
      exposed = true;
    const request = JSON.parse(text);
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
    const b = await bridge(`http://127.0.0.1:${addr.port}/v1`, "fixture", 11, false);
    try {
      const result = await scrapyard({ files: c.files, objective: c.objective }, b.base);
      expect(result).toEqual({
        final: true,
        failed: false,
        tools: 2,
        errors: 0,
        outside: false,
        files: c.control,
      });
      expect(b.usage).toMatchObject({ requests: 3, receipts: 3, blocked: false, transport: false });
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
});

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
