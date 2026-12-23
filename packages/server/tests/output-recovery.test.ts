// SPDX-License-Identifier: Apache-2.0
import "./synthetic-directory.js";
import { afterEach, expect, it, vi } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import { loadSettings } from "../src/config.js";
import { outputReport } from "../src/context/report.js";
import { createApp } from "../src/http/app.js";
import { DeltaBus } from "../src/http/delta-bus.js";
import { resolveModelWindows } from "../src/model/capacity.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import { OutputBudget, OutputLimitError, outputPolicy } from "../src/model/output-budget.js";
import { RunUsage } from "../src/model/usage.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

afterEach(() => {
  vi.restoreAllMocks();
});
const coder = new AgentDefinitionRegistry().forRole("coder");
const turn = {
  sessionId: "s",
  agentRunId: "r",
  objective: "edit a.ts",
  systemPrompt: "",
  observations: [],
  artifacts: {},
};
const edit = {
  ...turn,
  artifacts: { requiresWorkspaceEdit: true },
  observations: [
    {
      callId: "1",
      name: "filesystem.read_file",
      arguments: { path: "a.ts" },
      output: "x",
      ok: true,
    },
  ],
};
const tools = [
  { name: "apply_patch", group: "filesystem", description: "edit", readOnly: false },
  { name: "filesystem.read_file", group: "search", description: "read", readOnly: true },
];
const patch = (filePath = "a.ts") => ({
  index: 0,
  function: {
    name: "apply_patch",
    arguments: JSON.stringify({
      filePath,
      action: "update",
      patch: "<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE",
    }),
  },
});
const frame = (delta: unknown, finish_reason?: string) => ({ choices: [{ delta, finish_reason }] });
const usage = { prompt_tokens: 400, completion_tokens: 1024 };
const stream = (...chunks: unknown[]) =>
  new Response(
    chunks.map((x) => "data: " + (typeof x === "string" ? x : JSON.stringify(x)) + "\n\n").join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
const complete = () => stream(frame({ content: "complete" }, "stop"), "[DONE]");
const cut = () =>
  stream(frame({ tool_calls: [patch("wrong.ts")] }, "length"), { choices: [], usage }, "[DONE]");
function setup(responses: Response[], maxTokens = 8192) {
  const requests: Record<string, unknown>[] = [];
  const bus = new DeltaBus();
  const reject = vi.fn();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
    requests.push(JSON.parse(String(init?.body)));
    const next = responses.shift();
    if (!next) throw Error("Unexpected retry");
    return next;
  });
  const model = new OpenAICompatibleAgentModel(
    "http://localhost/v1",
    "fixture",
    "",
    1,
    undefined,
    true,
    bus,
    undefined,
    undefined,
    undefined,
    outputPolicy({ outputBudget: { initialTokens: 1024, maxTokens } }),
  );
  return { requests, bus, reject, model };
}

it("[model.streamend] never hands off unterminated text or a complete-looking tool and restarts only once", async () => {
  for (const bad of [
    stream(frame({ content: "fragment" })),
    stream(frame({ tool_calls: [patch()] })),
    stream(frame({ content: "fragment" }), "{broken", "[DONE]"),
  ]) {
    const { bus, model, requests, reject } = setup([bad, complete()]);
    expect(await model.step(coder, turn, tools, undefined, reject)).toMatchObject({
      step: { type: "final", content: "complete" },
    });
    expect(requests).toEqual([requests[0], requests[0]]);
    expect(reject).toHaveBeenCalledWith({
      kind: "stream-incomplete",
      attempt: 1,
      limit: 2,
      outputTokens: 1024,
      nextOutputTokens: 1024,
      action: "restart",
    });
    expect(
      bus
        .recent("s")
        .filter((d) => d.kind === "text.delta")
        .map((d) => d.chunk)
        .join(""),
    ).toBe("complete");
  }
  const { model, requests } = setup([stream(), stream(), complete()]);
  await expect(model.step(coder, turn, tools)).rejects.toThrow(OutputLimitError);
  expect(requests).toHaveLength(2);
});
it("[model.narrow] a capped edit allows one new native update to the already read path", async () => {
  const { model, requests, reject } = setup(
    [cut(), stream(frame({ tool_calls: [patch()] }, "tool_calls"))],
    1024,
  );
  expect(await model.step(coder, edit, tools, undefined, reject)).toMatchObject({
    step: { type: "tool", call: { name: "apply_patch", arguments: { filePath: "a.ts" } } },
  });
  expect(requests).toHaveLength(2);
  expect(requests[1]?.tools).toHaveLength(1);
  expect(requests[1]?.reasoning_effort).toBe("none");
  expect(JSON.stringify(requests[1])).not.toContain("wrong.ts");
  expect(reject).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "output-limit", action: "narrow", nextOutputTokens: 1024 }),
  );
});
it("[model.clamp] identical observed ceilings after growth stop a third blind request", async () => {
  const { model, requests } = setup([cut(), cut(), complete()]);
  await expect(model.step(coder, turn, tools)).rejects.toThrow(OutputLimitError);
  expect(requests.map((r) => r.max_tokens)).toEqual([1024, 2048]);
});

it("[model.recoveryguard] declines an unmetered restart, honors cancellation and charges late receipts once", async () => {
  const missing = setup([stream(frame({ content: "unfinished" })), complete()]);
  const meter = { charge: vi.fn(), beforeRequest: vi.fn(), remainingTokens: () => 8000 };
  await expect(
    missing.model.step(coder, turn, tools, undefined, missing.reject, meter),
  ).rejects.toThrow(OutputLimitError);
  expect(missing.requests).toHaveLength(1);
  expect(missing.reject).toHaveBeenCalledWith(
    expect.objectContaining({ action: "stop", nextOutputTokens: null }),
  );
  const paid = setup([
    stream(frame({ content: "unfinished" }), { usage, choices: [] }),
    complete(),
  ]);
  await paid.model.step(coder, turn, tools, undefined, paid.reject, meter);
  expect(meter.charge.mock.calls).toEqual([
    [{ promptTokens: 400, completionTokens: 1024, cachedTokens: 0 }],
  ]);
  const cancel = new AbortController();
  const stopped = setup([
    new Response(
      new ReadableStream(
        {
          pull(controller) {
            cancel.abort();
            controller.close();
          },
        },
        { highWaterMark: 0 },
      ),
    ),
    complete(),
  ]);
  await expect(
    stopped.model.step(coder, turn, tools, cancel.signal, stopped.reject),
  ).rejects.toThrow(/aborted/);
  expect(stopped.requests).toHaveLength(1);
  expect(stopped.reject).not.toHaveBeenCalled();
  const filtered = setup([
    stream(frame({ content: "fragment" }, "content_filter"), "[DONE]"),
    complete(),
  ]);
  await expect(filtered.model.step(coder, turn, tools)).rejects.toThrow(/rejected/);
  expect(filtered.requests).toHaveLength(1);
});
it("[model.narrowscope] refuses batches, out-of-scope paths, deletes, premature answers and repeated cuts", async () => {
  for (const reply of [
    stream(frame({ tool_calls: [patch("other.ts")] }), "[DONE]"),
    stream(frame({ tool_calls: [patch(), { ...patch(), index: 1 }] }), "[DONE]"),
    stream(
      frame({
        tool_calls: [
          {
            ...patch(),
            function: {
              name: "apply_patch",
              arguments: JSON.stringify({ action: "delete", filePath: "a.ts" }),
            },
          },
        ],
      }),
      "[DONE]",
    ),
    complete(),
    cut(),
  ]) {
    const { model, requests } = setup([cut(), reply, complete()], 1024);
    await expect(model.step(coder, edit, tools)).rejects.toThrow();
    expect(requests).toHaveLength(2);
  }
  const noRoom = setup([cut(), complete()], 1024);
  await expect(
    noRoom.model.step(coder, edit, tools, undefined, noRoom.reject, {
      charge: vi.fn(),
      beforeRequest: vi.fn(),
      remainingTokens: () => (noRoom.requests.length ? 500 : 8000),
    }),
  ).rejects.toThrow(OutputLimitError);
  expect(noRoom.requests).toHaveLength(1);
});
it("[model.recoveryreport] projects only numeric evidence and the first subsequent plan of the same run", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp(fixture.settings, new FakePlanningModel());
  try {
    const { engine, store } = app.services;
    const { id } = await engine.createSession("demo");
    const run = store.getOrchestratorRunId(id);
    const other = store.createAgentRun({
      sessionId: id,
      role: "coder",
      modelId: "fake",
      worktreePath: "repo",
    });
    const plan = {
      phase: "act",
      basis: "phase",
      inputSource: "estimate",
      inputTokens: 100,
      windowTokens: 8192,
      reserveTokens: 4096,
      maxTokens: 4096,
      targetTokens: 1024,
      outputTokens: 1024,
      limitedBy: "target",
      attempt: 2,
    };
    const fault = {
      role: "coder",
      kind: "stream-incomplete",
      attempt: 1,
      limit: 2,
      outputTokens: 1024,
      nextOutputTokens: 1024,
      action: "restart",
      detail: "private",
    };
    expect(outputReport(store, id)).toEqual({});
    store.appendEvent(id, run, "MODEL_RESPONSE_REJECTED", fault);
    store.appendEvent(id, other, "CONTEXT_USAGE_PLANNED", plan);
    expect(outputReport(store, id)).toMatchObject({
      truncations: 0,
      streamInterruptions: 1,
      retryStarted: false,
    });
    store.appendEvent(id, run, "CONTEXT_USAGE_PLANNED", { ...plan, attempt: 1 });
    store.appendEvent(id, run, "CONTEXT_USAGE_PLANNED", plan);
    expect(outputReport(store, id).retryStarted).toBe(false);
    store.appendEvent(id, run, "MODEL_RESPONSE_REJECTED", fault);
    store.appendEvent(id, run, "CONTEXT_USAGE_PLANNED", plan);
    store.appendEvent(id, other, "MODEL_RESPONSE_REJECTED", {
      kind: "unknown-tool",
      role: "coder",
      attempt: 1,
      limit: 3,
    });
    const report = outputReport(store, id);
    expect(report).toMatchObject({
      truncations: 0,
      streamInterruptions: 2,
      retryStarted: true,
      latestRejection: { kind: "stream-incomplete", action: "restart" },
    });
    expect(JSON.stringify(report)).not.toContain("private");
  } finally {
    await app.close();
    await fixture.cleanup();
  }
});

it("[model.capacity] uses verified live slot windows per route, respects explicit limits and never treats training context as capacity", async () => {
  const local = "http://localhost/v1";
  const target = "http://127.0.0.1:9200/v1";
  const config = loadSettings({
    SCRAPYARD_MODEL_NAME: "main",
    SCRAPYARD_MODEL_BASE_URL: local,
    SCRAPYARD_MODEL_ROUTES_JSON: JSON.stringify({
      coder: {
        model: "other",
        baseUrl: target,
        harnessProfile: {
          contextWindow: 65536,
          reserveTokens: 12288,
          outputBudget: { maxTokens: 16384 },
        },
      },
      reviewer: { model: "main", harnessProfile: { contextWindow: 8192 } },
    }),
  });
  const calls = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const other = String(url) === target + "/models";
    expect(String(url)).toBe((other ? target : local) + "/models");
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).has("authorization")).toBe(!other);
    return Response.json({
      data: [
        {
          id: other ? "other" : "main",
          meta: { n_ctx: other ? 131072 : 32768, n_ctx_train: 1048576 },
        },
      ],
    });
  });
  const resolved = await resolveModelWindows(config);
  expect(resolved.capacity).toEqual([
    {
      source: "native",
      nativeWindow: 32768,
      windowTokens: 32768,
      reserveTokens: 8192,
      outputCeiling: 8192,
    },
    {
      source: "native",
      nativeWindow: 131072,
      windowTokens: 65536,
      reserveTokens: 12288,
      outputCeiling: 12288,
    },
    {
      source: "native",
      nativeWindow: 32768,
      windowTokens: 8192,
      reserveTokens: 2048,
      outputCeiling: 2048,
    },
  ]);
  expect(resolved.settings.contextBudget?.contextWindow).toBe(32768);
  expect(JSON.parse(resolved.settings.modelRoutesJson).coder.harnessProfile.contextWindow).toBe(
    65536,
  );
  expect(config.contextBudget?.contextWindow).toBeUndefined();
  const solo = { ...config, modelRoutesJson: "{}" };
  for (const [fields, reported] of [
    [{ context_length: 262144, max_model_len: 262144 }, 262144],
    [{ context_length: 131072, max_model_len: 32768 }, 32768],
    [{ context_length: 32768, max_model_len: 131072 }, 32768],
    [{ context_length: 131072, max_model_len: 131072, meta: { n_ctx: 16384 } }, 16384],
  ] as const) {
    calls.mockResolvedValueOnce(Response.json({ data: [{ id: "main", ...fields }] }));
    expect((await resolveModelWindows(solo)).capacity).toMatchObject([
      { source: "native", nativeWindow: reported, windowTokens: reported },
    ]);
  }
  calls.mockResolvedValueOnce(
    Response.json({ data: [{ id: "main", context_length: 262144, max_model_len: 262144 }] }),
  );
  const capped = { ...solo, contextBudget: { ...solo.contextBudget, contextWindow: 64000 } };
  expect((await resolveModelWindows(capped)).capacity).toMatchObject([
    { source: "native", nativeWindow: 262144, windowTokens: 64000 },
  ]);
  for (const data of [
    [{ id: "main", meta: { n_ctx_train: 1048576 } }],
    [{ id: "main", meta: { n_ctx: 5 } }],
    [{ id: "main", context_length: 262144 }],
    [{ id: "main", max_model_len: 262144 }],
    [{ id: "main", context_length: 262144, max_model_len: "262144" }],
    [{ id: "main", context_length: 262144, max_model_len: 5 }],
  ]) {
    calls.mockResolvedValueOnce(Response.json({ data }));
    expect((await resolveModelWindows(solo)).capacity).toMatchObject([
      { source: "configured", nativeWindow: null, windowTokens: 64000 },
    ]);
  }
  calls.mockResolvedValueOnce(
    Response.json({ data: [{ id: "main", meta: { n_ctx: 131072 } }, { id: "agent" }] }),
  );
  expect((await resolveModelWindows(solo)).capacity).toMatchObject([
    { source: "unavailable", nativeWindow: null },
  ]);
});

it("[model.runreserve] preserves final output after a limited edit and debits stored receipts across ledger reloads", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp(fixture.settings, new FakePlanningModel());
  try {
    const { engine, store } = app.services;
    const { id } = await engine.createSession("demo");
    const run = store.createAgentRun({
      sessionId: id,
      role: "coder",
      modelId: "fake",
      worktreePath: "repo",
    });
    const policy = outputPolicy({ outputBudget: { agentRunTokens: 8192, maxTokens: 4096 } });
    const ledger = () => new RunUsage(store, id, run);
    const meter = ledger();
    meter.charge({ promptTokens: 15000, cachedTokens: 0, completionTokens: 6274 });
    const editBudget = new OutputBudget(policy, ledger(), 4096);
    expect(editBudget.fields(400, "edit")).toMatchObject({ max_tokens: 894 });
    expect(outputReport(store, id).plan).toMatchObject({
      limitedBy: "output",
      remainingOutputTokens: 894,
    });
    expect(() => editBudget.requireReceipt()).toThrow(OutputLimitError);
    meter.charge({ promptTokens: 200, cachedTokens: 0, completionTokens: 894 });
    expect(() => new OutputBudget(policy, ledger()).fields(400, "edit")).toThrow(OutputLimitError);
    expect(new OutputBudget(policy, ledger()).fields(400, "act")).toMatchObject({
      max_tokens: 1024,
    });
    expect(() => new OutputBudget(policy).fields(400, "act")).toThrow(OutputLimitError);
  } finally {
    await app.close();
    await fixture.cleanup();
  }
});

it("[model.early] changes the first capped edit request and scopes its extra allowance", async () => {
  const { model, requests, reject } = setup(
    [cut(), stream(frame({ tool_calls: [patch()] }, "tool_calls"))],
    4096,
  );
  await model.step(coder, edit, tools, undefined, reject);
  expect(requests.map((r) => r.max_tokens)).toEqual([1024, 2048]);
  expect(requests[1]?.tools).toHaveLength(1);
  expect(reject).toHaveBeenCalledWith(
    expect.objectContaining({ action: "narrow", nextOutputTokens: 2048 }),
  );
});

it("[model.streamframes] rejects damaged UTF-8, socket failures and late cuts, and honors a stop frame without a sentinel", async () => {
  const unfinished = "data: " + JSON.stringify(frame({ content: "fragment" })) + "\n\n";
  for (const response of [
    new Response(new Uint8Array([...new TextEncoder().encode(unfinished), 0xe5])),
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(unfinished));
        },
        pull(c) {
          c.error(Error("socket ended"));
        },
      }),
    ),
    stream(frame({ content: "fragment" }), frame({}, "length"), { choices: [], usage }, "[DONE]"),
    stream(
      frame(
        { tool_calls: [patch(), { index: 1, function: { name: "apply_patch" } }] },
        "tool_calls",
      ),
      "[DONE]",
    ),
  ]) {
    const { model, requests, bus } = setup([
      response,
      stream(frame({ content: "complete" }, "stop")),
    ]);
    expect(await model.step(coder, turn, tools)).toMatchObject({
      step: { type: "final", content: "complete" },
    });
    expect(requests).toHaveLength(2);
    expect(bus.recent("s").map((d) => d.chunk)).toEqual(["complete"]);
  }
});

it("[model.finish] a blocked or explicitly unfinished non-stream response cannot supply tool arguments", async () => {
  for (const finish_reason of ["content_filter", null, "error"]) {
    const { requests } = setup([
      Response.json({ choices: [{ finish_reason, message: { tool_calls: [patch()] } }], usage }),
    ]);
    const model = new OpenAICompatibleAgentModel("http://localhost/v1", "fixture", "", 1);
    const meter = { charge: vi.fn(), beforeRequest: vi.fn() };
    await expect(model.step(coder, turn, tools, undefined, undefined, meter)).rejects.toThrow(
      "no usable completion",
    );
    expect(meter.charge).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(1);
  }
});
