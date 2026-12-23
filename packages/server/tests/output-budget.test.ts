// SPDX-License-Identifier: Apache-2.0
import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import type { ModelResponseRejection } from "@scrapyard/protocol";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import { loadSettings } from "../src/config.js";
import { contextBudget } from "../src/context/budget.js";
import { LlamaContextEngine } from "../src/context/llama.js";
import { planInputWindow, planOutputWindow } from "../src/context/usage-planner.js";
import { createApp } from "../src/http/app.js";
import { OpenAICompatiblePlanningModel } from "../src/model/openai.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import { OutputBudget, OutputLimitError, outputPolicy } from "../src/model/output-budget.js";
import type { ModelMeter } from "../src/model/types.js";
import { createPlan, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

afterEach(() => {
  vi.restoreAllMocks();
});

const definition = new AgentDefinitionRegistry().forRole("coder");
const turn = {
  sessionId: "session",
  agentRunId: "run",
  objective: "exercise",
  systemPrompt: "",
  observations: [],
  artifacts: {},
};
const tools = [{ name: "apply_patch", group: "code", description: "edit", readOnly: false }];
const model = () => new OpenAICompatibleAgentModel("http://localhost/v1", "fixture", "local", 1);
const usage = (completion: number) => ({
  prompt_tokens: 200,
  completion_tokens: completion,
  prompt_tokens_details: { cached_tokens: 110 },
});
const cut = () =>
  Response.json({
    choices: [
      {
        finish_reason: "length",
        message: {
          tool_calls: [{ function: { name: "apply_patch", arguments: '{"patch":"private"}' } }],
        },
      },
    ],
    usage: usage(1024),
  });
const ok = () =>
  Response.json({
    choices: [{ finish_reason: "stop", message: { content: "complete" } }],
    usage: usage(30),
  });
const meter = () => ({
  beforeRequest: vi.fn(),
  charge: vi.fn(),
  outputHistory: { short: 0 },
});
function capture(responses: (() => Response)[]) {
  const bodies: Record<string, unknown>[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return responses.shift()!();
  });
  return bodies;
}

it("[model.output] rejects complete-looking truncated tools, keeps input stable and decays the run-local cap", async () => {
  const bodies = capture([cut, ok, ok, ok, ok]);
  const a = meter(),
    b = meter();
  const adapter = model();
  const reject = vi.fn();
  const invoke = (m: ModelMeter, agentRunId: string) =>
    adapter.step(definition, { ...turn, agentRunId }, tools, undefined, reject, m);
  expect(await invoke(a, "a")).toMatchObject({
    step: { type: "final", content: "complete" },
    promptTokens: 400,
    completionTokens: 1054,
    cachedTokens: 220,
    singlePromptTokens: 200,
  });
  expect(reject.mock.calls).toEqual([
    [
      {
        kind: "output-limit",
        attempt: 1,
        limit: 3,
        outputTokens: 1024,
        nextOutputTokens: 2048,
      },
    ],
  ]);
  expect(bodies[1]).toEqual({ ...bodies[0], max_tokens: 2048 });
  expect(a.charge.mock.calls).toEqual([
    [{ promptTokens: 200, completionTokens: 1024, cachedTokens: 110 }],
    [{ promptTokens: 200, completionTokens: 30, cachedTokens: 110 }],
  ]);
  await invoke(b, "b");
  await invoke(a, "a");
  await invoke(a, "a");
  expect(bodies.map((x) => x.max_tokens)).toEqual([1024, 2048, 1024, 2048, 1024]);
});

it("[model.outputstream] catches a length-only SSE frame before accepting a native tool and charges the trailing usage", async () => {
  const bodies = capture([
    () =>
      new Response(
        [
          {
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, function: { name: "apply_patch", arguments: "{}" } }],
                },
              },
            ],
          },
          { choices: [{ finish_reason: "length" }] },
          { choices: [], usage: usage(1024) },
        ]
          .map((x) => "data: " + JSON.stringify(x) + "\n\n")
          .join("") + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      ),
    ok,
  ]);
  const ledger = meter();
  const result = await model().step(definition, turn, tools, undefined, undefined, ledger);
  expect(result).toMatchObject({
    step: { type: "final", content: "complete" },
    completionTokens: 1054,
  });
  expect(ledger.charge).toHaveBeenCalledTimes(2);
  expect(bodies.map((x) => x.max_tokens)).toEqual([1024, 2048]);
});

it("shares the response attempt limit with repairs and never parses an incomplete envelope", async () => {
  const broken = () =>
    Response.json({ choices: [{ finish_reason: "length", message: { tool_calls: [{}] } }] });
  const bodies = capture([broken, broken, broken]);
  const rejected: ModelResponseRejection[] = [];
  await expect(
    model().step(definition, turn, tools, undefined, (r) => rejected.push(r)),
  ).rejects.toBeInstanceOf(OutputLimitError);
  expect(bodies.map((x) => x.max_tokens)).toEqual([1024, 2048, 4096]);
  expect(rejected.at(-1)).toMatchObject({ attempt: 3, limit: 3, nextOutputTokens: null });
  expect(rejected).toHaveLength(3);
});

it("does not reclassify a malformed answer or cancellation as an output retry", async () => {
  const bodies = capture([
    () => Response.json({ choices: [{ message: { content: null }, finish_reason: "stop" }] }),
    ok,
    cut,
  ]);
  const controller = new AbortController();
  await model().step(definition, turn, tools);
  await expect(
    model().step(definition, turn, tools, controller.signal, () => controller.abort()),
  ).rejects.toThrow(/aborted/);
  expect(bodies.map((x) => x.max_tokens)).toEqual([1024, 1024, 1024]);
});

it("[model.outputbounds] respects the next prompt, route reserve, session remainder and missing usage", () => {
  const config = loadSettings({
    SCRAPYARD_OUTPUT_BUDGET_JSON:
      '{"initialTokens":128,"maxTokens":512,"field":"max_completion_tokens"}',
  });
  const policy = outputPolicy(config, { contextWindow: 1024, reserveTokens: 250 });
  const ledger = { ...meter(), remainingTokens: () => 386 };
  const budget = new OutputBudget(policy, ledger);
  expect(budget.fields()).toEqual({ max_completion_tokens: 128 });
  budget.truncated(usage(128), 1, 3);
  expect(budget.fields()).toEqual({ max_completion_tokens: 186 });
  expect(() => budget.truncated(usage(186), 2, 3)).toThrow(OutputLimitError);
  const unknown = new OutputBudget(policy, ledger);
  unknown.fields();
  expect(() => unknown.truncated(undefined, 1, 3)).toThrow(OutputLimitError);
  const reserved = new OutputBudget(policy);
  reserved.fields();
  reserved.truncated(usage(128), 1, 3);
  expect(reserved.fields()).toEqual({ max_completion_tokens: 250 });
  const tight = new OutputBudget(policy);
  tight.fields();
  expect(() => tight.truncated({ prompt_tokens: 900, completion_tokens: 128 }, 1, 3)).toThrow(
    OutputLimitError,
  );
  const disabled = new OutputBudget(outputPolicy(config, { outputBudget: false }));
  expect(disabled.fields()).toEqual({});
  expect(() => disabled.truncated(usage(1), 1, 3)).toThrow(OutputLimitError);
  for (const value of ['{"maxTokens":0}', '{"initialTokens":5,"maxTokens":4}', '{"other":1}'])
    expect(() => loadSettings({ SCRAPYARD_OUTPUT_BUDGET_JSON: value })).toThrow();
});

it("never accepts even a syntactically valid plan on length or replays the partial output", async () => {
  const plan = createPlan();
  const response = (reason: string, objective: string, tokens: number) => () =>
    Response.json({
      choices: [
        { finish_reason: reason, message: { content: JSON.stringify({ ...plan, objective }) } },
      ],
      usage: usage(tokens),
    });
  const bodies = capture([response("length", "partial", 2048), response("stop", "full", 100)]);
  const result = await new OpenAICompatiblePlanningModel(
    "http://localhost/v1",
    "fixture",
    "local",
    1,
  ).generatePlan("task", "repo");
  expect(result).toMatchObject({
    plan: { objective: "full" },
    promptTokens: 400,
    completionTokens: 2148,
  });
  expect(bodies[0]?.max_tokens).toBe(2048);
  expect(bodies[1]).toEqual({ ...bodies[0], max_tokens: 4096 });
});

it("[model.outputchat] never delivers a partial chat and charges both requests even for the same client turn", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp(fixture.settings, new FakePlanningModel());
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const { engine, store } = app.services;
  const { id } = await engine.createSession();
  const bodies = capture([
    () =>
      Response.json({
        choices: [{ finish_reason: "length", message: { content: "private-partial" } }],
        usage: usage(2048),
      }),
    ok,
  ]);
  const messageId = randomUUID();
  const post = () =>
    app.inject({
      method: "POST",
      url: "/v1/sessions/" + id + "/chat",
      payload: { messageId, content: "question" },
    });
  const first = await post();
  expect(first.statusCode, first.body).toBe(200);
  expect((await post()).statusCode).toBe(200);
  expect(bodies.map((x) => x.max_tokens)).toEqual([2048, 4096]);
  const events = store.listEvents(id);
  expect(JSON.stringify(events)).not.toContain("private-partial");
  const report = await app.inject({ url: "/v1/sessions/" + id + "/context" });
  expect(report.statusCode).toBe(200);
  expect(report.json()).toMatchObject({
    truncations: 1,
    latestRejection: { kind: "output-limit", outputTokens: 2048, nextOutputTokens: 4096 },
    streamInterruptions: 0,
    retryStarted: true,
    plan: {
      phase: "chat",
      attempt: 2,
      basis: "length",
      inputTokens: 200,
      inputSource: "provider",
      outputTokens: 4096,
    },
  });
  expect(report.body).not.toContain("private-partial");
  expect(
    events.filter((e) => e.eventType === "MODEL_RESPONSE_REJECTED").map((e) => e.payload),
  ).toEqual([
    {
      role: "orchestrator",
      kind: "output-limit",
      attempt: 1,
      limit: 3,
      outputTokens: 2048,
      nextOutputTokens: 4096,
    },
  ]);
  expect(store.getAgentRun(store.getOrchestratorRunId(id))).toMatchObject({
    promptTokens: 400,
    completionTokens: 2078,
  });
});

it("[model.outputstop] halts at the configured route cap without running tools, repairing the task or escalating", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp(
    {
      ...fixture.settings,
      modelRoutesJson: JSON.stringify({
        coder: {
          model: "fixture",
          harnessProfile: { outputBudget: { initialTokens: 1024, maxTokens: 1024 } },
        },
      }),
      maxRepairRounds: 2,
    },
    new FakePlanningModel(),
  );
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const { engine, store, multiAgent } = app.services;
  const { id } = await engine.createSession("demo");
  await engine.submitPlan(id, createPlan());
  await engine.resolveApproval(id, true, store.currentPlanSeq(id));
  const bodies = capture([cut]);
  const result = await multiAgent.executeReadyTasks(id, { profile: "fast" });
  expect(result.completedTaskIds).toHaveLength(0);
  expect(bodies.map((x) => x.max_tokens)).toEqual([1024]);
  const events = store.listEvents(id);
  expect(events.filter((e) => ["TOOL_RESULT", "REPAIR_ATTEMPTED"].includes(e.eventType))).toEqual(
    [],
  );
  expect(events.find((e) => e.eventType === "MODEL_RESPONSE_REJECTED")?.payload).toEqual({
    role: "coder",
    kind: "output-limit",
    attempt: 1,
    limit: 3,
    outputTokens: 1024,
    nextOutputTokens: null,
  });
  expect(store.listAgentRuns(id).find((r) => r.role === "coder")).toMatchObject({
    promptTokens: 200,
    completionTokens: 1024,
    status: "failed",
  });
});

it("[context.planning] rejects a request with no session room before spending or attaching a project", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp({ ...fixture.settings, maxTokensPerSession: 10 }, new FakePlanningModel());
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const { engine, store } = app.services;
  const { id } = await engine.createSession();
  const bodies = capture([]);
  const post = await app.inject({
    method: "POST",
    url: "/v1/sessions/" + id + "/chat",
    payload: { messageId: randomUUID(), content: "private-question" },
  });
  expect(post.statusCode).toBe(409);
  expect(bodies).toHaveLength(0);
  const report = await app.inject({ url: "/v1/sessions/" + id + "/context" });
  expect(report.json()).toMatchObject({
    truncations: 0,
    plan: {
      inputSource: "estimate",
      phase: "chat",
      remainingTokens: 10,
      outputTokens: 0,
      limitedBy: "session",
    },
  });
  expect(report.body).not.toContain("private-question");
  expect(
    store.listEvents(id).find((e) => e.eventType === "BUDGET_EXCEEDED")?.payload,
  ).toMatchObject({ usedTokens: 0, maxTokensPerSession: 10 });
  const other = await engine.createSession();
  expect(
    (await app.inject({ url: "/v1/sessions/" + other.id + "/context" })).json().plan,
  ).toBeUndefined();
  expect(() =>
    store.appendEvent(id, store.getOrchestratorRunId(id), "CONTEXT_USAGE_PLANNED", {
      phase: "edit",
    }),
  ).toThrow(/repository/);
});

it("[context.constraints] composes independent limits without turning cached input into space", () => {
  const input = planInputWindow(contextBudget({ contextWindow: 4096, reserveTokens: 1000 }), 3000);
  expect(input.inputLimit).toBe(3096);
  expect(input.needsCompaction(2999)).toBe(false);
  expect(input.needsCompaction(2999, 1000, 1001)).toBe(true);
  const request = {
    phase: "edit",
    basis: "phase",
    inputSource: "estimate",
    attempt: 1,
    targetTokens: 512,
    inputTokens: 100,
    windowTokens: 4096,
    reserveTokens: 1000,
    maxTokens: 1024,
  } as const;
  expect(planOutputWindow(request)).toMatchObject({ limitedBy: "target", outputTokens: 512 });
  for (const [override, limitedBy] of [
    [{ maxTokens: 256 }, "route"],
    [{ reserveTokens: 256 }, "reserve"],
    [{ windowTokens: 356 }, "window"],
    [{ remainingTokens: 356 }, "session"],
  ] as const)
    expect(planOutputWindow({ ...request, ...override })).toMatchObject({
      limitedBy,
      outputTokens: 256,
    });
  const trace = vi.fn();
  const measured = new OutputBudget(outputPolicy(), {
    ...meter(),
    promptMeter: {
      source: "llama-cpp",
      estimated: 200,
      tokenized: 700,
      window: 64000,
      createdAt: 1,
      cached: 600,
    },
    remainingTokens: () => 1000,
    recordPlan: trace,
  });
  expect(measured.fields(150, "edit")).toEqual({ max_tokens: 300 });
  expect(trace.mock.calls[0]?.[0]).toMatchObject({
    inputSource: "tokenizer",
    inputTokens: 700,
    limitedBy: "session",
    outputTokens: 300,
  });
});

it("[thinking.wire] persists chat controls, carries them through PLAN and isolates the side channel and coding privileges", async () => {
  const fixture = await fixtureWorkspace();
  const settings = {
    ...fixture.settings,
    modelProvider: "llama-cpp" as const,
    maxReasoningChars: 3000,
  };
  let app = createApp(settings);
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const chat = await app.services.engine.createSession();
  const path = "/v1/sessions/" + chat.id;
  const post = (suffix: string, payload: object) =>
    app.inject({ method: "POST", url: path + "/" + suffix, payload });
  const bodies = capture([
    ok,
    ok,
    () => Response.json({ choices: [{ message: { content: JSON.stringify(createPlan()) } }] }),
    ok,
  ]);
  expect((await post("thinking", { level: "high" })).statusCode).toBe(200);
  expect((await post("thinking/more", {})).json()).toMatchObject({
    thinkingLevel: "max",
    thinkingBudgetBoostChars: 8000,
  });
  expect(app.services.controls.effectiveReasoningBudget(chat.id)).toBe(3000);
  expect(() => app.services.controls.pause(chat.id)).toThrow();
  expect(() => app.services.controls.setUltracode(chat.id)).toThrow();
  await app.close();
  app = createApp(settings);
  expect((await app.inject({ url: path + "/controls" })).json()).toMatchObject({
    thinkingLevel: "max",
    thinkingBudgetBoostChars: 8000,
  });
  expect((await post("chat", { messageId: randomUUID(), content: "hello" })).statusCode).toBe(200);
  expect(bodies[0]).toMatchObject({
    reasoning_effort: "high",
    chat_template_kwargs: { enable_thinking: true },
    reasoning_budget_tokens: 2560,
    max_tokens: 4608,
  });
  expect((await app.inject({ url: path + "/context" })).json().plan.thinking).toEqual({
    level: "max",
    requestedCap: "llama-cpp",
    reasoningTokens: 2560,
    answerTokens: 2048,
  });
  expect((await post("thinking", { level: "off" })).json().thinkingBudgetBoostChars).toBe(0);
  expect((await post("chat", { messageId: randomUUID(), content: "next" })).statusCode).toBe(200);
  expect(bodies[1]).toMatchObject({
    reasoning_effort: "none",
    chat_template_kwargs: { enable_thinking: false },
    reasoning_budget_tokens: 0,
    max_tokens: 2048,
  });
  const project = await app.services.engine.createSession("demo");
  const { controls, engine, store } = app.services;
  controls.setThinkingLevel(project.id, "high");
  await engine.generatePlan(project.id, "test");
  expect(bodies[2]).toMatchObject({
    reasoning_effort: "high",
    reasoning_budget_tokens: 1024,
    max_tokens: 3072,
  });
  const sourceSeq = store.appendEvent(
    project.id,
    store.getOrchestratorRunId(project.id),
    "SESSION_CHAT",
    { role: "user", content: "question" },
  ).seq;
  const version = store.getConversation(project.id).version;
  const asked = await app.inject({
    method: "POST",
    url: "/v1/sessions/" + project.id + "/side-chats",
    payload: {
      sideId: randomUUID(),
      messageId: randomUUID(),
      sourceSeq,
      excerpt: "",
      previousTurns: 0,
      content: "hello",
    },
  });
  expect(asked.statusCode).toBe(200);
  expect(bodies[3]).toMatchObject({
    reasoning_effort: "high",
    reasoning_budget_tokens: 1024,
    max_tokens: 3072,
  });
  expect(store.getConversation(project.id).version).toBe(version);
  controls.setUltracode(project.id);
  expect(controls.setUltracode(project.id, false)).toMatchObject({
    thinkingLevel: "medium",
    thinkingBudgetBoostChars: 0,
  });
});

it("[thinking.reserve] adapts only from numeric reasoning usage, preserves an answer share and resets on level changes", async () => {
  const recordPlan = vi.fn();
  const ledger = { ...meter(), recordPlan, thinking: { level: "medium" as const, boostChars: 0 } };
  const withUsage = (n: number) => () =>
    Response.json({
      choices: [{ finish_reason: "stop", message: { content: "ok" } }],
      usage: { ...usage(900), completion_tokens_details: { reasoning_tokens: n } },
    });
  const bodies = capture([withUsage(800), withUsage(9999), ok, ok]);
  const agent = model();
  await agent.step(definition, turn, [], undefined, undefined, ledger);
  await agent.step(definition, turn, [], undefined, undefined, ledger);
  expect(recordPlan.mock.calls[1]?.[0].thinking).toEqual({
    level: "medium",
    reasoningTokens: 320,
    answerTokens: 768,
    observedTokens: 800,
  });
  await agent.step(
    definition,
    { ...turn, artifacts: { forceAnswerNow: true } },
    [],
    undefined,
    undefined,
    ledger,
  );
  await agent.step(definition, turn, [], undefined, undefined, ledger);
  expect(bodies.map((b) => b.max_tokens)).toEqual([1024, 1088, 1024, 1024]);
  expect(bodies[2]?.reasoning_effort).toBe("none");
  expect(recordPlan.mock.calls[2]?.[0].thinking).toEqual({
    level: "off",
    reasoningTokens: 0,
    answerTokens: 1024,
  });
  const small = new OutputBudget(outputPolicy({ outputBudget: { maxTokens: 91 } }), ledger, 1024, {
    level: "max",
    boostChars: 64000,
  });
  expect(small.fields(0, "act", 1, true)).toEqual({ max_tokens: 91, reasoning_budget_tokens: 45 });
  expect(recordPlan.mock.calls.at(-1)?.[0].thinking).toEqual({
    level: "max",
    requestedCap: "llama-cpp",
    reasoningTokens: 45,
    answerTokens: 46,
  });
});

it("[thinking.levels] sends each effort, including with an explicitly unmanaged output cap", async () => {
  const calls = capture([ok, ok, ok, ok, ok, ok]);
  const agent = model();
  for (const level of ["off", "low", "medium", "high", "max"] as const) {
    await agent.step(definition, turn, [], undefined, undefined, {
      ...meter(),
      thinking: { level, boostChars: 0 },
    });
  }
  expect(calls.map((b) => [b.reasoning_effort, b.max_tokens])).toEqual([
    ["none", 1024],
    ["low", 1024],
    ["medium", 1024],
    ["high", 2048],
    ["high", 3072],
  ]);
  const unmanaged = new OpenAICompatibleAgentModel(
    "http://localhost/v1",
    "fixture",
    "local",
    1,
    undefined,
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
  );
  await unmanaged.step(definition, turn, [], undefined, undefined, {
    ...meter(),
    thinking: { level: "low", boostChars: 0 },
  });
  expect(calls.every((b) => !("reasoning_budget_tokens" in b))).toBe(true);
  expect(calls[5]?.reasoning_effort).toBe("low");
  expect(calls[5]).not.toHaveProperty("max_tokens");
});

it("[thinking.llama] sends a bounded reasoning cap, forgets unreported samples and never compounds outliers", async () => {
  const ledger = { ...meter(), thinking: { level: "medium" as const, boostChars: 0 } };
  const next = () => new OutputBudget(outputPolicy(), ledger);
  for (let i = 0; i < 10; i++) {
    const budget = next();
    expect(budget.fields(200, "act", 1, true)).toEqual({
      max_tokens: 1024,
      reasoning_budget_tokens: 256,
    });
    budget.observe({
      completion_tokens: 900,
      completion_tokens_details: { reasoning_tokens: 895 },
    });
    const enlarged = next();
    expect(enlarged.fields(200, "act", 1, true)).toEqual({
      max_tokens: 1088,
      reasoning_budget_tokens: 320,
    });
    enlarged.observe(
      i % 2
        ? { completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 999 } }
        : { completion_tokens: 100 },
    );
  }
  const bodies = capture([ok, ok]);
  const agent = new OpenAICompatibleAgentModel(
    "http://localhost/v1",
    "fixture",
    "local",
    1,
    new LlamaContextEngine("http://localhost"),
  );
  await agent.step(definition, turn, [], undefined, undefined, ledger);
  await agent.step(
    definition,
    { ...turn, artifacts: { forceAnswerNow: true } },
    [],
    undefined,
    undefined,
    ledger,
  );
  expect(bodies[0]).toMatchObject({ reasoning_budget_tokens: 256, max_tokens: 1024 });
  expect(bodies[1]).toMatchObject({
    reasoning_effort: "none",
    reasoning_budget_tokens: 0,
    max_tokens: 1024,
  });
});

it("[context.nonfinite] preserves the budget trigger when a soft input limit is not finite", () => {
  for (const reserveTokens of [1000, 2048]) {
    const budget = contextBudget({ contextWindow: 4096, reserveTokens, triggerRatio: 0.75 });
    const usual = reserveTokens === 1000 ? 3072 : 2048;
    for (const [limit, target] of [
      [Number.NaN, usual],
      [Infinity, usual],
      [-Infinity, usual],
      [undefined, usual],
      [1000, 1000],
      [9000, usual],
      [0, 0],
    ] as const) {
      const win = planInputWindow(budget, limit);
      expect(win.inputLimit).toBe(4096 - reserveTokens);
      expect(win.needsCompaction(target)).toBe(true);
      expect(win.needsCompaction(target + 1)).toBe(true);
      expect(win.needsCompaction(target, 101, 100)).toBe(true);
      if (target > 0) {
        expect(win.needsCompaction(target - 1)).toBe(false);
        expect(win.needsCompaction(target - 1, 100, 101)).toBe(true);
      }
    }
  }
});
