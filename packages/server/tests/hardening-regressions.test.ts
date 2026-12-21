import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { KernelTurn } from "@scrapyard/kernel";
import type { AgentDefinition, JsonRpcResponse } from "@scrapyard/protocol";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createUnifiedPatch } from "../src/code-mutate/unified-diff.js";
import { buildRepoMap } from "../src/code-search/repo-map.js";
import { shouldUseLlamaContext } from "../src/config.js";
import { createApp } from "../src/http/app.js";
import { DiagnosticVerifier } from "../src/lsp-verify/diagnostic-diff.js";
import { OpenAICompatiblePlanningModel } from "../src/model/openai.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import type { AgentModel, AgentStepGeneration, AgentToolDescriptor } from "../src/model/types.js";
import { createServices } from "../src/services.js";
import { sanitizedChildEnv } from "../src/terminal/env.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

describe("P0/P1 architectural hardening regressions", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await fixture.cleanup();
  });

  it("isolates tool-driven Coder mutations and Verifier terminal checks inside candidate worktrees", async () => {
    const observedInMainDuringRun: string[] = [];
    let sessionWorktreePath = "";

    const toolDrivingModel: AgentModel = {
      modelId: "tool-coder",
      async step(definition: AgentDefinition, turn: KernelTurn): Promise<AgentStepGeneration> {
        if (definition.role === "explorer") {
          return {
            step: { type: "final", content: "Explored hello.txt", artifact: null },
            promptTokens: 20,
            cachedTokens: 0,
            completionTokens: 10,
          };
        }
        if (definition.role === "coder") {
          const candidateIndex = Number(turn.artifacts.candidate ?? 1);
          if (turn.observations.length === 0) {
            return {
              step: {
                type: "tool",
                call: {
                  id: randomUUID(),
                  name: "apply_patch",
                  group: "filesystem",
                  arguments: {
                    filePath: "hello.txt",
                    action: "update",
                    patch:
                      candidateIndex === 1
                        ? "<<<<<<< SEARCH\nhello\n=======\nhello\nfrom-candidate-1\n>>>>>>> REPLACE"
                        : "<<<<<<< SEARCH\nhello\n=======\nhello\nfrom-candidate-2-bad\n>>>>>>> REPLACE",
                  },
                },
              },
              promptTokens: 40,
              cachedTokens: 10,
              completionTokens: 20,
            };
          }
          if (sessionWorktreePath) {
            observedInMainDuringRun.push(
              await fs.readFile(path.join(sessionWorktreePath, "hello.txt"), "utf8"),
            );
          }
          return {
            step: {
              type: "final",
              content: `Candidate ${candidateIndex} updated hello.txt via apply_patch`,
              artifact: null,
            },
            promptTokens: 50,
            cachedTokens: 30,
            completionTokens: 10,
          };
        }
        if (turn.observations.length === 0) {
          return {
            step: {
              type: "tool",
              call: {
                id: randomUUID(),
                name: "terminal.exec",
                group: "shell",
                arguments: {
                  command: process.execPath,
                  args: ["-e", "console.log(require('fs').readFileSync('hello.txt', 'utf8'))"],
                },
              },
            },
            promptTokens: 30,
            cachedTokens: 10,
            completionTokens: 10,
          };
        }
        const terminalOutput = JSON.stringify(turn.observations[0]?.output ?? "");
        const approved = terminalOutput.includes("from-candidate-1");
        return {
          step: {
            type: "final",
            content: approved ? "verified candidate 1" : "rejected candidate 2",
            artifact: { approved, reason: approved ? "matched candidate 1" : "wrong candidate" },
          },
          promptTokens: 40,
          cachedTokens: 20,
          completionTokens: 10,
        };
      },
    };

    const services = createServices(
      { ...fixture.settings, executionProfile: "thorough" },
      new FakePlanningModel(),
      toolDrivingModel,
    );
    const session = await services.engine.createSession("demo");
    sessionWorktreePath = session.worktreePath;
    await services.engine.generatePlan(session.id, "Update hello.txt via tools");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );

    const result = await services.multiAgent.executeReadyTasks(session.id);
    expect(result.completedTaskIds).toHaveLength(1);
    expect(result.blockedTaskIds).toEqual([]);
    // Neither candidate leaked into session.worktreePath during parallel candidate execution.
    expect(observedInMainDuringRun.length).toBeGreaterThanOrEqual(2);
    expect(observedInMainDuringRun.every((text) => text === "hello\n")).toBe(true);
    // Only the verified winner (candidate 1) was promoted to session.worktreePath.
    expect(await fs.readFile(path.join(session.worktreePath, "hello.txt"), "utf8")).toBe(
      "hello\nfrom-candidate-1\n",
    );
    expect(await fs.readFile(path.join(fixture.repoPath, "hello.txt"), "utf8")).toBe("hello\n");
    services.store.close();
  });

  it("[acp.edit] rejects a final claim after only a read and keeps valid edits", async () => {
    const name = "filesystem.read_file";
    const read = { name, group: "filesystem", description: "Read source", readOnly: true };
    const patch = {
      name: "apply_patch",
      group: "filesystem",
      description: "Edit source",
      readOnly: false,
    };
    const requests: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)));
      const content =
        requests.length === 2
          ? "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n"
          : "Done.";
      return Response.json({ choices: [{ message: { content } }] });
    });
    const model = new OpenAICompatibleAgentModel("https://example.test/v1", "test", "test", 5);
    const coder: AgentDefinition = {
      name: "coder",
      role: "coder",
      description: "test",
      toolGroups: ["filesystem"],
      toolNames: [name, patch.name],
      modelRoute: "coder",
      systemPrompt: "Implement",
      maxParallel: 1,
      bestOfN: 1,
    };
    const turn: KernelTurn = {
      sessionId: randomUUID(),
      agentRunId: randomUUID(),
      objective: "Fix a function",
      systemPrompt: "Implement",
      artifacts: { requiresWorkspaceEdit: true },
      observations: [{ callId: randomUUID(), name, ok: true, output: "a\n" }],
    };
    const rejected = vi.fn();
    const first = await model.step(coder, turn, [read, patch], undefined, rejected);
    expect(rejected).toHaveBeenCalledTimes(1);
    expect(first.step).toMatchObject({
      type: "final",
      content: expect.stringContaining("diff --git"),
    });
    expect(requests[1]).not.toHaveProperty("tools");
    turn.observations.push({ callId: randomUUID(), name: patch.name, ok: true, output: "applied" });
    expect((await model.step(coder, turn, [read, patch])).step).toMatchObject({
      type: "final",
      content: "Done.",
    });
    expect(requests).toHaveLength(3);
  });

  it("asks a text-only coder for a Harness tool when the first reply only describes a remote workspace", async () => {
    const requests: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)));
      const content =
        requests.length === 1
          ? "Completed in my workspace."
          : JSON.stringify({
              type: "tool",
              call: { name: "code_search.search", arguments: { query: "hello" } },
            });
      return Response.json({ choices: [{ message: { content } }] });
    });
    const model = new OpenAICompatibleAgentModel("https://example.test/v1", "test", "test", 5);
    const name = "code_search.search";
    const rejected = vi.fn();
    const step = await model.step(
      {
        name: "coder",
        role: "coder",
        description: "test",
        toolGroups: ["search"],
        toolNames: [name],
        modelRoute: "coder",
        systemPrompt: "Implement",
        maxParallel: 1,
        bestOfN: 1,
      },
      {
        sessionId: randomUUID(),
        agentRunId: randomUUID(),
        objective: "Edit the greeting",
        systemPrompt: "Implement",
        observations: [],
        artifacts: { requiresWorkspaceEdit: true },
      },
      [{ name, group: "search", description: "Search the assigned worktree", readOnly: true }],
      undefined,
      rejected,
    );
    expect(rejected).toHaveBeenCalledExactlyOnceWith({
      kind: "invalid-response",
      attempt: 1,
      limit: 3,
    });
    expect(requests).toHaveLength(2);
    expect(requests[1]).not.toHaveProperty("tools");
    expect(step.step).toMatchObject({
      type: "tool",
      call: { name, group: "search", arguments: { query: "hello" } },
    });
  });

  it("supports native OpenAI tool_calls, omits llama.cpp fields for cloud APIs, and self-repairs invalid output", async () => {
    expect(
      shouldUseLlamaContext({
        modelProvider: "auto",
        modelBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
        llamaCppEndpoint: "http://llama-server:8081",
      }),
    ).toBe(false);
    expect(
      shouldUseLlamaContext({
        modelProvider: "auto",
        modelBaseUrl: "http://127.0.0.1:8081/v1",
        llamaCppEndpoint: "http://127.0.0.1:8081",
      }),
    ).toBe(true);
    expect(
      shouldUseLlamaContext({
        modelProvider: "openai",
        modelBaseUrl: "http://127.0.0.1:8081/v1",
        llamaCppEndpoint: "http://127.0.0.1:8081",
      }),
    ).toBe(false);

    const requests: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        requests.push(body);
        if (requests.length === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "call_provider_123",
                        type: "function",
                        function: {
                          name: "code_search__search",
                          arguments: JSON.stringify({ query: "hello", mode: "text" }),
                        },
                      },
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 100, completion_tokens: 20 },
            }),
            { status: 200 },
          );
        }
        if (requests.length === 2) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: "not valid json for verifier" } }],
              usage: { prompt_tokens: 50, completion_tokens: 10 },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    type: "final",
                    content: "verified after retry",
                    artifact: { approved: true, reason: "repaired" },
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 70, completion_tokens: 15 },
          }),
          { status: 200 },
        );
      }),
    );

    const agentModel = new OpenAICompatibleAgentModel(
      "https://generativelanguage.googleapis.com/v1beta/openai/",
      "gemini-test",
      "secret-key",
      10,
    );
    const tools: AgentToolDescriptor[] = [
      {
        name: "code_search.search",
        group: "search",
        description: "Search code",
        readOnly: true,
        inputSchema: { type: "object", properties: { query: { type: "string" } } },
      },
    ];
    const coderDef: AgentDefinition = {
      name: "coder",
      role: "coder",
      description: "Coder",
      toolGroups: ["search"],
      toolNames: ["code_search.search"],
      modelRoute: "coder",
      systemPrompt: "Implement.",
      maxParallel: 1,
      bestOfN: 1,
    };
    const first = await agentModel.step(
      coderDef,
      {
        sessionId: randomUUID(),
        agentRunId: randomUUID(),
        objective: "search hello",
        systemPrompt: "Implement.",
        observations: [],
        artifacts: {},
      },
      tools,
    );
    expect(requests[0]).not.toHaveProperty("id_slot");
    expect(requests[0]).not.toHaveProperty("cache_prompt");
    expect(first.step).toMatchObject({
      type: "tool",
      call: {
        name: "code_search.search",
        group: "search",
        arguments: { query: "hello", mode: "text" },
      },
    });

    const verifierDef: AgentDefinition = {
      ...coderDef,
      name: "verifier",
      role: "verifier",
    };
    const repaired = await agentModel.step(
      verifierDef,
      {
        sessionId: randomUUID(),
        agentRunId: randomUUID(),
        objective: "verify",
        systemPrompt: "Verify.",
        observations: [],
        artifacts: {},
      },
      [],
    );
    expect(repaired.step).toMatchObject({
      type: "final",
      artifact: { approved: true, reason: "repaired" },
    });
    expect(requests).toHaveLength(3);

    // Planning model normalizes non-UUID task IDs returned by small models.
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      objective: "Fix bug",
                      summary: "One step plan",
                      tasks: [
                        {
                          id: "task-1",
                          title: "Patch file",
                          verification: "Run npm test",
                        },
                      ],
                    }),
                  },
                },
              ],
            }),
            { status: 200 },
          ),
      ),
    );
    const planner = new OpenAICompatiblePlanningModel(
      "https://generativelanguage.googleapis.com/v1beta/openai/",
      "gemini-test",
      "secret-key",
      10,
    );
    const planned = await planner.generatePlan("Fix bug", "summary");
    expect(planned.plan.tasks[0]?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it("fails fast on missing pluginPaths and makes all core/coding DSH tools reachable by default roles", () => {
    expect(() =>
      createServices(
        {
          ...fixture.settings,
          pluginPaths: [path.join(fixture.root, "does-not-exist-plugins")],
        },
        new FakePlanningModel(),
      ),
    ).toThrow(/configured plugin path does not exist/);

    const services = createServices(fixture.settings, new FakePlanningModel());
    const reachable = new Set<string>();
    for (const role of ["explorer", "coder", "verifier"] as const) {
      const def = services.agentDefinitions.forRole(role);
      const scoped = services.pluginBus.scoped({
        sessionId: randomUUID(),
        agentRunId: randomUUID(),
        role: def.role,
        groups: def.toolGroups,
        toolNames: def.toolNames,
      });
      for (const tool of scoped.list()) {
        reachable.add(tool.name);
      }
    }
    expect([...reachable]).toEqual(
      expect.arrayContaining([
        "skills.activate",
        "filesystem.read_file",
        "git.status",
        "git.diff",
        "lsp.call",
        "mcp.call",
        "code_search.repo_map",
        "code_search.search",
        "code_search.symbol_nav",
        "code_search.read_symbol",
        "apply_patch",
        "ast_rewrite",
        "lsp_check",
        "lsp_refactor",
        "code_hygiene",
        "terminal.exec",
        "terminal.session",
      ]),
    );
    services.store.close();
  });

  it("produces multi-hunk diffs, maps export const symbols, handles diagnostic line shifts, and strips secrets from child env", async () => {
    const oldLines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
    const newLines = [...oldLines];
    newLines[1] = "line 2 edited";
    newLines[27] = "line 28 edited";
    const patch = createUnifiedPatch(
      "a/demo.txt",
      "b/demo.txt",
      `${oldLines.join("\n")}\n`,
      `${newLines.join("\n")}\n`,
    );
    const hunkHeaders = patch.split("\n").filter((line) => line.startsWith("@@ "));
    expect(hunkHeaders).toHaveLength(2);

    await fs.writeFile(
      path.join(fixture.repoPath, "modern.ts"),
      `export const greet = (name: string) => \`hi \${name}\`;\nexport const VERSION = "1.0.0";\n`,
    );
    await execa("git", ["add", "modern.ts"], { cwd: fixture.repoPath });
    await execa("git", ["commit", "-m", "add modern exports"], { cwd: fixture.repoPath });
    const map = await buildRepoMap(fixture.repoPath, { maxTokens: 2_000 });
    expect(map.entities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "greet", kind: "function" }),
        expect.objectContaining({ name: "VERSION", kind: "const" }),
      ]),
    );

    const verifier = new DiagnosticVerifier({} as never, {} as never, {} as never);
    const introduced = verifier.diff(
      {
        capturedAt: 1,
        diagnostics: [
          {
            file: "a.ts",
            line: 10,
            character: 2,
            code: 2304,
            category: "error",
            message: "old err",
          },
        ],
      },
      {
        capturedAt: 2,
        diagnostics: [
          {
            file: "a.ts",
            line: 15,
            character: 2,
            code: 2304,
            category: "error",
            message: "old err",
          },
        ],
      },
    );
    expect(introduced).toEqual([]);

    const safeEnv = sanitizedChildEnv({
      PATH: "/usr/bin",
      SCRAPYARD_MODEL_API_KEY: "super-secret",
      GEMINI_API_KEY: "gemini-secret",
      GITHUB_TOKEN: "gh-secret",
      NODE_ENV: "test",
    });
    expect(safeEnv.PATH).toBe("/usr/bin");
    expect(safeEnv.NODE_ENV).toBe("test");
    expect(safeEnv.SCRAPYARD_MODEL_API_KEY).toBeUndefined();
    expect(safeEnv.GEMINI_API_KEY).toBeUndefined();
    expect(safeEnv.GITHUB_TOKEN).toBeUndefined();
  });

  it("supports remote monitor UI, Open WebUI metadata chat_id + /act, observer WS safety, and VS Code activity/sync", async () => {
    const app = createApp(
      { ...fixture.settings, apiToken: "monitor-secret" },
      new FakePlanningModel(),
      new FakeAgentModel(),
    );

    // Unauthenticated API calls are rejected when apiToken is set; /monitor shell stays accessible.
    const unauth = await app.inject({ method: "GET", url: "/v1/sessions" });
    expect(unauth.statusCode).toBe(401);
    const monitor = await app.inject({ method: "GET", url: "/monitor" });
    expect(monitor.statusCode).toBe(200);
    expect(monitor.body).toContain("Scrapyard Harness");

    const authHeaders = { authorization: "Bearer monitor-secret" };
    const planRes = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: authHeaders,
      payload: {
        model: "scrapyard/demo (remote)",
        metadata: { chat_id: "openwebui-meta-1" },
        stream: false,
        messages: [{ role: "user", content: "/plan Append scrapyard" }],
      },
    });
    expect(planRes.statusCode).toBe(200);
    const planText = planRes.json().choices[0].message.content as string;
    const match = planText.match(/Session ID: `([0-9a-f-]+)`/i);
    expect(match?.[1]).toBeTruthy();
    const sessionId = match?.[1] as string;

    // /act approves and executes ready tasks directly from Open WebUI.
    const actRes = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: authHeaders,
      payload: {
        model: "scrapyard/demo (remote)",
        headers: {},
        metadata: { chat_id: "openwebui-meta-1" },
        stream: false,
        messages: [{ role: "user", content: "/act " + /Plan #(\d+)/.exec(planText)?.[1] }],
      },
    });
    expect(actRes.statusCode).toBe(200);
    expect(actRes.json().choices[0].message.content).toContain("1 completed");

    // Connect a VS Code node AND a separate WebUI Monitor observer WS; observer must NOT clobber VS Code node.
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const wsUrl = `${address.replace(/^http/, "ws")}/v1/ws?token=monitor-secret`;
    const vscodeWs = new WebSocket(wsUrl);
    const observerWs = new WebSocket(wsUrl);
    const observerEvents: Record<string, unknown>[] = [];
    const syncedPatches: string[] = [];

    const vscodePending = new Map<number, (response: JsonRpcResponse) => void>();
    let rpcId = 1;
    vscodeWs.on("message", (data) => {
      const msg = JSON.parse(data.toString()) as Record<string, unknown>;
      if (
        msg.method === "node.apply_patch" &&
        (typeof msg.id === "string" || typeof msg.id === "number")
      ) {
        const params = msg.params as { patch?: string };
        syncedPatches.push(params.patch ?? "");
        vscodeWs.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }));
        return;
      }
      if (msg.jsonrpc === "2.0" && typeof msg.id === "number") {
        vscodePending.get(msg.id)?.(msg as JsonRpcResponse);
      }
    });
    observerWs.on("message", (data) => {
      const msg = JSON.parse(data.toString()) as Record<string, unknown>;
      if (msg.event === "event.stream") {
        observerEvents.push(msg);
      }
    });

    await Promise.all([
      new Promise<void>((resolve, reject) => {
        vscodeWs.once("open", () => resolve());
        vscodeWs.once("error", reject);
      }),
      new Promise<void>((resolve, reject) => {
        observerWs.once("open", () => resolve());
        observerWs.once("error", reject);
      }),
    ]);

    const callVscode = (method: string, params: Record<string, unknown>) =>
      new Promise<JsonRpcResponse>((resolve) => {
        const id = rpcId++;
        vscodePending.set(id, resolve);
        vscodeWs.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      });

    const listed = await callVscode("session.list", {});
    expect(listed.error).toBeUndefined();
    expect((listed.result as { sessions: { id: string }[] }).sessions.map((s) => s.id)).toContain(
      sessionId,
    );

    await callVscode("node.register", { nodeId: "vscode-node-1", sessionId });
    await callVscode("session.attach", { sessionId, role: "node" });

    // Observer attaches AFTER VS Code node registers.
    observerWs.send(
      JSON.stringify({ jsonrpc: "2.0", id: 999, method: "session.attach", params: { sessionId } }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));

    // VS Code reports local file save activity, and server syncs verified worktree diff to VS Code node.
    await callVscode("node.activity", { sessionId, kind: "file_saved", detail: "hello.txt" });
    const nodes = await app.inject({
      method: "GET",
      url: `/v1/sessions/${sessionId}/nodes`,
      headers: authHeaders,
    });
    expect(nodes.statusCode).toBe(200);
    expect(nodes.json()).toEqual([{ nodeId: "vscode-node-1", sessionIds: [sessionId] }]);

    const syncRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/node/sync`,
      headers: authHeaders,
    });
    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.json()).toMatchObject({ synced: true });
    expect(syncedPatches[0]).toContain("scrapyard");

    // Wait briefly for 500ms event poller to stream VS Code NODE_ACTIVITY to the WebUI observer.
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(
      observerEvents.some(
        (msg) =>
          (msg.payload as { event?: { eventType?: string; sourceClient?: string } })?.event
            ?.eventType === "NODE_ACTIVITY" &&
          (msg.payload as { event?: { sourceClient?: string } })?.event?.sourceClient === "VSCODE",
      ),
    ).toBe(true);

    vscodeWs.close();
    observerWs.close();
    await app.close();
  });
});
