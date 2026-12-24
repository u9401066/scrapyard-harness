// SPDX-License-Identifier: Apache-2.0

import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import { GitWorktreeBackend } from "../src/backends/git-worktree.js";
import { loadSettings } from "../src/config.js";
import { LlamaContextEngine } from "../src/context/llama.js";
import { countLlamaPrompt } from "../src/context/tokenizer.js";
import { localFetch, localUrl } from "../src/local-network.js";
import { McpHub } from "../src/mcp/hub.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import { RoutedAgentModel } from "../src/model/router.js";
import { TerminalExecRunner } from "../src/terminal/exec-runner.js";
import { fixtureWorkspace } from "./helpers.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("[privacy.local] rejects public endpoints, userinfo, ambiguous URLs, legacy critics and off-host MCP before fetch", async () => {
  const dispatch = vi.spyOn(globalThis, "fetch").mockRejectedValue(Error("unexpected"));
  const settings = loadSettings({});
  expect(settings.userPluginDir).toBeUndefined();
  expect(() => loadSettings({ SCRAPYARD_REASONING_CRITIC_URL: "http://127.0.0.1" })).toThrow(
    /removed/,
  );
  for (const url of [
    "https://outside.invalid",
    "http://127.0.0.1.outside.invalid",
    "http://user@127.0.0.1",
    "http://127.0.0.1/?key=test",
    "http://169.254.169.254",
    "http://0.0.0.0",
    "http://[::ffff:cb00:7101]",
    "http://[2001:db8::1]",
    "file:///local",
    "http://0xcb007101",
  ]) {
    expect(() => loadSettings({ SCRAPYARD_MODEL_BASE_URL: url })).toThrow();
    await expect(localFetch(url)).rejects.toThrow(/Blocked/);
    expect(await countLlamaPrompt(url, "", {})).toEqual({ source: "fallback" });
  }
  for (const url of [
    "http://localhost",
    "http://127.0.0.1",
    "http://10.1.1.2",
    "http://172.16.0.2",
    "http://192.168.1.3",
    "http://[::1]",
    "http://[fd00::1]",
    "http://llama-server:8081/v1",
  ])
    expect(localUrl(url).origin).toBe(new URL(url).origin);
  const model = new OpenAICompatibleAgentModel(settings.modelBaseUrl, "local", "", 1);
  const llama = new LlamaContextEngine(settings.llamaCppEndpoint);
  expect(
    () =>
      new RoutedAgentModel(
        model,
        JSON.stringify({ coder: { model: "demo", baseUrl: "https://outside.invalid" } }),
        settings,
        llama,
      ),
  ).toThrow();
  const hub = new McpHub(
    JSON.stringify([
      { name: "outside", url: "https://outside.invalid/mcp" },
      { name: "lan", url: "http://10.0.0.4/mcp" },
    ]),
  );
  expect(await hub.catalog()).toEqual([]);
  expect(hub.diagnostics()).toHaveLength(2);
  const scope = {
    sessionId: "s",
    agentRunId: "a",
    role: "coder" as const,
    groups: ["mcp"] as const,
  };
  await expect(
    hub.call("mcp", "check", { server: "outside", arguments: { sample: true } }, scope),
  ).rejects.toThrow(/Blocked/);
  expect(dispatch).not.toHaveBeenCalled();
});

it("[privacy.redirect] refuses POST replay even to a second loopback path", async () => {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? "");
    req.resume();
    res.writeHead(req.url === "/307" ? 307 : 308, { location: "/sink" });
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Expected TCP");
  const root = "http://127.0.0.1:" + address.port;
  for (const status of [307, 308])
    await expect(
      localFetch(root + "/" + status, { method: "POST", body: "synthetic", redirect: "follow" }),
    ).rejects.toThrow();
  const hub = new McpHub(JSON.stringify([{ name: "local", url: root + "/mcp" }]));
  expect(await hub.catalog()).toEqual([]);
  expect(hits).toEqual(["/307", "/308", "/mcp"]);
});

it("[privacy.key] never forwards fallback authentication to a different inference origin", async () => {
  const settings = loadSettings({
    SCRAPYARD_MODEL_BASE_URL: "http://127.0.0.1:4321/v1",
    SCRAPYARD_MODEL_API_KEY: "fixture",
  });
  const def = new AgentDefinitionRegistry().forRole("coder");
  const model = new OpenAICompatibleAgentModel(settings.modelBaseUrl, "local", "", 1);
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) =>
      String(url).endsWith("/models")
        ? Response.json({ data: [{ id: "local" }] })
        : Response.json({ choices: [{ message: { content: "done" } }] }),
    );
  for (const [port, auth] of [
    [4321, "Bearer fixture"],
    [4322, null],
  ] as const) {
    const router = new RoutedAgentModel(
      model,
      JSON.stringify({
        [def.modelRoute]: { model: "local", baseUrl: "http://127.0.0.1:" + port + "/v1" },
      }),
      settings,
      new LlamaContextEngine(settings.llamaCppEndpoint),
    );
    await router.step(
      def,
      {
        sessionId: "s",
        agentRunId: "a",
        objective: "task",
        systemPrompt: "",
        artifacts: {},
        observations: [],
      },
      [],
    );
    const options = send.mock.calls.at(-1)?.[1];
    expect(options?.redirect).toBe("error");
    expect(new Headers(options?.headers).get("authorization")).toBe(auth);
  }
});

it("[privacy.model] sends the exact private inference identifier and withholds the entire absolute model path from run labels", async () => {
  const def = new AgentDefinitionRegistry().forRole("coder");
  let expected = "";
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) =>
      String(url).endsWith("/models")
        ? Response.json({ data: [{ id: expected }] })
        : Response.json({ choices: [{ message: { content: "done" } }] }),
    );
  for (const [id, label] of [
    ["/private/fixture.gguf", "(private)"],
    ["C:\\private\\file.gguf", "(private)"],
    ["org/registered", "org/registered"],
  ] as const) {
    expected = id;
    const agent = new OpenAICompatibleAgentModel("http://127.0.0.1:4321/v1", id, "", 1);
    expect(agent.modelId).toBe(label);
    await agent.step(
      def,
      {
        sessionId: "s",
        agentRunId: "a",
        objective: "test",
        systemPrompt: "",
        artifacts: {},
        observations: [],
      },
      [],
    );
    expect(JSON.parse(String(send.mock.calls.at(-1)?.[1]?.body)).model).toBe(id);
  }
});

it("[privacy.tools] starts hook commands and DSH terminals with isolated networking and no inherited service environment", async () => {
  const f = await fixtureWorkspace();
  onTestFinished(f.cleanup);
  vi.stubEnv("UNRELATED_FIXTURE_VALUE", "private");
  const script =
    'const net=require("node:net");net.connect(1,"127.0.0.1").on("error",e=>console.log(e.code,Boolean(process.env.UNRELATED_FIXTURE_VALUE)))';
  const backend = new GitWorktreeBackend(f.root, 5);
  const first = await backend.runCommand(f.root, [process.execPath, "-e", script]);
  const second = await new TerminalExecRunner(f.settings.dataDir).run(f.root, "s", {
    command: process.execPath,
    args: ["-e", script],
    timeoutMs: 5000,
    foldMode: "raw",
    maxOutputChars: 5000,
  });
  for (const result of [first, second]) {
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("ENETUNREACH false");
  }
});
