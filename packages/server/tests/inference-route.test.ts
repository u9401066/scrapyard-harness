// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import { loadSettings } from "../src/config.js";
import { LlamaContextEngine } from "../src/context/llama.js";
import { localFetch } from "../src/local-network.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import { RoutedAgentModel } from "../src/model/router.js";
import { checkCatalog, inspectProtocol, probe } from "./arena/probe.js";
import { responsesProbe } from "./arena/responses.js";

const base = "http://127.0.0.1:18128/v1";
const model = "synthetic-model";
const native = { id: model, owned_by: "llamacpp" };
const agent = { id: "agent", owned_by: "llama-mcp-router" };
afterEach(() => {
  vi.restoreAllMocks();
});

it("[router.scope] denies virtual models and unexpected catalogs before any prompt", async () => {
  const dispatch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    expect(url).toBe(base + "/models");
    return Response.json({ data: [native, agent] });
  });
  expect(() => loadSettings({ SCRAPYARD_MODEL_NAME: " Agent " })).toThrow();
  const settings = loadSettings({});
  const fallback = new OpenAICompatibleAgentModel(base, model, "", 1);
  for (const target of [{ model: "agent" }, { model, harnessProfile: { reviewModel: "AGENT" } }]) {
    expect(
      () =>
        new RoutedAgentModel(
          fallback,
          JSON.stringify({ coder: target }),
          settings,
          new LlamaContextEngine(settings.llamaCppEndpoint),
        ),
    ).toThrow();
  }
  await expect(probe(base, "agent", "router-chat")).rejects.toThrow("approved");
  await expect(probe("https://outside.invalid/v1", model, "router-chat")).rejects.toThrow(
    "Blocked",
  );
  expect(dispatch).not.toHaveBeenCalled();
  await expect(probe(base, model)).rejects.toThrow("route");
  await expect(responsesProbe(base, model)).rejects.toThrow("route");
  dispatch.mockResolvedValueOnce(Response.json({ data: [native] }));
  await expect(probe(base, model, "router-chat")).rejects.toThrow("route");
  for (const data of [[native, native], [{ ...agent, id: model }], []]) {
    dispatch.mockResolvedValueOnce(Response.json({ data }));
    await expect(checkCatalog(base, model, "router-chat")).rejects.toThrow("approved");
  }
  expect(dispatch).toHaveBeenCalledTimes(6);
});

it("[router.native] restricts chat opt-out and bypass to the synthetic diagnostic and meters both transports", async () => {
  vi.spyOn(console, "table").mockImplementation(() => {});
  let router = true;
  const posts: boolean[] = [];
  const modes: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    expect(init?.redirect).toBe("error");
    if (url === base + "/models")
      return Response.json({ data: router ? [native, agent] : [native] });
    expect(url).toBe(base + "/chat/completions");
    const headers = new Headers(init?.headers);
    expect(headers.get("x-router-bypass")).toBe(router ? "1" : null);
    expect(headers.has("authorization")).toBe(false);
    const data = JSON.parse(String(init?.body));
    expect(data.model).toBe(model);
    expect(data.messages).toHaveLength(1);
    expect(data.messages[0].content.startsWith("chat: ")).toBe(router);
    expect(data.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual([
      "read_file",
    ]);
    posts.push(data.stream);
    modes.push([data.tool_choice, data.reasoning_effort ?? "omitted", data.stream].join("/"));
    const content = {
      tool_calls: [{ index: 0, function: { name: "read_file", arguments: '{"path":"index.ts"}' } }],
    };
    const choice = { finish_reason: "tool_calls", [data.stream ? "delta" : "message"]: content };
    const value = { choices: [choice], usage: { prompt_tokens: 118, completion_tokens: 61 } };
    return data.stream
      ? new Response("data: " + JSON.stringify(value) + "\n\ndata: [DONE]\n\n")
      : Response.json(value);
  });
  for (const route of ["router-chat", "native"] as const) {
    router = route === "router-chat";
    expect((await probe(base, model, route)).map((r) => r.ready)).toEqual([true, true]);
  }
  expect(posts).toEqual([false, true, false, true]);
  modes.length = 0;
  expect(await probe(base, model, "tools")).toHaveLength(8);
  expect(modes).toEqual(
    ["none", "omitted"].flatMap((effort) =>
      ["auto", "required"].flatMap((choice) =>
        [false, true].map((stream) => [choice, effort, stream].join("/")),
      ),
    ),
  );
  const fragments = ["<tool_", "call>...</tool_call>"]
    .map((content) => "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n")
    .join("");
  expect(inspectProtocol(fragments, true)).toMatchObject({
    markup: true,
    ready: false,
    nativeTool: false,
  });
});

it("[router.guard] discards delegated responses without reading, retrying or changing MCP", async () => {
  for (const path of ["/chat/completions", "/responses"]) {
    for (const header of [
      "X-Router-Agent",
      "x-router-tools",
      "x-router-loaded",
      "x-router-select-ms",
      "x-router-pool",
    ]) {
      const cancel = vi.fn();
      const delegated = new Response(new ReadableStream({ cancel }), { headers: { [header]: "" } });
      const send = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ data: [native] }))
        .mockResolvedValue(delegated);
      await expect(
        localFetch(
          base + path,
          { method: "POST", body: JSON.stringify({ model }) },
          undefined,
          send,
        ),
      ).rejects.toThrow("Blocked delegated");
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledTimes(2);
    }
  }
  const mcp = new Response("ok", { headers: { "x-router-tools": "local" } });
  await expect(
    localFetch(base + "/responses", {}, new URL(base).origin, async () => mcp),
  ).resolves.toBe(mcp);
});

it("[router.preflight] the running server checks each route before sending content and fails closed on changes", async () => {
  vi.resetModules();
  const transport = await import("../src/local-network.js");
  const body = JSON.stringify({ model, messages: [{ role: "user", content: "synthetic" }] });
  const options = {
    method: "POST",
    headers: { authorization: "Bearer local-test", "x-opaque": "never-send-to-catalog" },
    body,
  };
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: [native] }))
    .mockResolvedValueOnce(new Response("ok"))
    .mockResolvedValueOnce(Response.json({ data: [native, agent] }))
    .mockResolvedValueOnce(new Response("x".repeat(256 * 1024 + 1)))
    .mockResolvedValueOnce(new Response("sensitive invalid input"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  const chat = () => transport.localFetch(base + "/chat/completions", options, undefined, send);
  expect(await (await chat()).text()).toBe("ok");
  await expect(chat()).rejects.toThrow("route");
  await expect(chat()).rejects.toThrow("size");
  await expect(chat()).rejects.toThrow("Check adapter model list");
  await expect(chat()).rejects.toThrow("Check adapter model list");
  for (const payload of ["{}", "{", JSON.stringify({ model: "agent" })]) {
    await expect(
      transport.localFetch(base + "/responses", { ...options, body: payload }, undefined, send),
    ).rejects.toThrow("Blocked");
  }
  expect(send).toHaveBeenCalledTimes(6);
  for (const [i, [url, init]] of send.mock.calls.entries()) {
    expect(init?.redirect).toBe("error");
    if (i === 1) {
      expect(init?.body).toBe(body);
      continue;
    }
    expect(url).toBe(base + "/models");
    expect(init?.method).toBe("GET");
    expect(init?.body).toBeUndefined();
    expect(init?.headers).toEqual({ authorization: "Bearer local-test" });
  }
});

const coder = new AgentDefinitionRegistry().forRole("coder");
const turn = {
  sessionId: "sample",
  agentRunId: "trial",
  objective: "Read a file.",
  systemPrompt: "test",
  artifacts: { thinkingLevel: "high" },
  observations: [],
};
const read = {
  name: "filesystem.read_file",
  group: "filesystem",
  description: "Read one",
  readOnly: true,
};
const mock = (message: unknown) =>
  Response.json({ choices: [{ message }], usage: { prompt_tokens: 35, completion_tokens: 19 } });
const wrapped =
  '<tool_call>{"type":"tool","call":{"name":"filesystem.read_file","arguments":{"path":"not-approved.txt"}}}</tool_call>';

it("[router.xml] rejects wrapped calls, repairs once using native tools and keeps the user's next turn unchanged", async () => {
  const received: unknown[] = [];
  const dispatch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (url === base + "/models") return Response.json({ data: [native] });
    const body = JSON.parse(String(init?.body));
    received.push(body);
    if (received.length === 1) return mock({ content: wrapped });
    if (received.length === 2)
      return mock({
        tool_calls: [
          { function: { name: body.tools[0].function.name, arguments: '{"path":"example.txt"}' } },
        ],
      });
    return mock({ content: "A document may mention <tool_call> tags." });
  });
  const agentModel = new OpenAICompatibleAgentModel(base, model, "", 1);
  const rejected: unknown[] = [];
  const history = { short: 0, level: "high/0", target: 3056 };
  const result = await agentModel.step(
    coder,
    turn,
    [read],
    undefined,
    (r) => {
      rejected.push(r);
    },
    { outputHistory: history, beforeRequest() {}, charge() {} },
  );
  expect(history).toMatchObject({ level: "high/0", target: 3056 });
  expect(result.step).toMatchObject({
    type: "tool",
    call: { name: read.name, arguments: { path: "example.txt" } },
  });
  expect(result).toMatchObject({ promptTokens: 70, completionTokens: 38 });
  expect(rejected).toMatchObject([{ kind: "invalid-response", reason: "text-tool", attempt: 1 }]);
  expect(JSON.stringify(received[1])).not.toContain("not-approved.txt");
  expect(received[0]).toMatchObject({ reasoning_effort: "high" });
  expect(received[1]).toMatchObject({ reasoning_effort: "none", tool_choice: "auto" });
  expect((await agentModel.step(coder, turn, [read])).step.type).toBe("final");
  expect(received[2]).toMatchObject({ reasoning_effort: "high" });
  expect(dispatch).toHaveBeenCalledTimes(6);
});

it("[router.retry] avoids replay of delegated responses and never widens tool permissions", async () => {
  const dispatch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ data: [native] }))
    .mockResolvedValueOnce(new Response("", { headers: { "X-Router-Agent": "fixture" } }));
  const agentModel = new OpenAICompatibleAgentModel(base, model, "", 1);
  await expect(agentModel.step(coder, turn, [read])).rejects.toThrow("Blocked delegated");
  expect(dispatch).toHaveBeenCalledTimes(2);
  dispatch
    .mockClear()
    .mockImplementation(async (url) =>
      url === base + "/models" ? Response.json({ data: [native] }) : mock({ content: wrapped }),
    );
  await expect(agentModel.step(coder, turn, [read])).rejects.toThrow("markup");
  expect(dispatch).toHaveBeenCalledTimes(4);
  dispatch.mockClear();
  await expect(agentModel.step(coder, turn, [])).rejects.toThrow("markup");
  expect(dispatch).toHaveBeenCalledTimes(2);
  dispatch
    .mockClear()
    .mockImplementation(async (url) =>
      url === base + "/models"
        ? Response.json({ data: [native] })
        : mock({ content: "I will read it " + wrapped }),
    );
  await expect(agentModel.step(coder, turn, [read])).rejects.toThrow("Wrapped tool");
  expect(dispatch).toHaveBeenCalledTimes(4);
});
