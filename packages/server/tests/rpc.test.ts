import { randomUUID } from "node:crypto";
import { type RpcSocket, ScrapyardRpcClient } from "@scrapyard/client";
import type { JsonRpcResponse } from "@scrapyard/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/http/app.js";
import { workspaceUpdates } from "../src/http/workspace-updates.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

describe("VS Code JSON-RPC node", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("[output.transport] scopes safe retry plans to the selected conversation on SSE and compact RPC", async () => {
    const app = createApp(fixture.settings, new FakePlanningModel());
    const { engine, store } = app.services;
    const { id } = await engine.createSession();
    const other = await engine.createSession();
    const run = store.getOrchestratorRunId(id);
    const plan = {
      phase: "chat",
      basis: "phase",
      inputSource: "estimate",
      inputTokens: 600,
      windowTokens: 8192,
      reserveTokens: 512,
      maxTokens: 4096,
      targetTokens: 1024,
      outputTokens: 1024,
      limitedBy: "target",
      attempt: 1,
    };
    const rejection = {
      kind: "output-limit",
      attempt: 1,
      limit: 2,
      outputTokens: 1024,
      nextOutputTokens: 2048,
    };
    store.appendEvent(id, run, "CONTEXT_USAGE_PLANNED", plan);
    store.appendEvent(id, run, "MODEL_RESPONSE_REJECTED", {
      ...rejection,
      role: "orchestrator",
      raw: "fixture-private",
    });
    const feed = workspaceUpdates(store, id);
    const unrelated = workspaceUpdates(store, other.id);
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const rpc = new ScrapyardRpcClient(
      address.replace(/^http/, "ws") + "/v1/ws",
      (url) => new WebSocket(url) as unknown as RpcSocket,
    );
    try {
      const initial = JSON.parse(feed.read().toString().slice(6));
      expect(initial.output).toMatchObject({
        plan,
        latestRejection: rejection,
        retryStarted: false,
        truncations: 1,
      });
      expect(JSON.stringify(initial)).not.toContain("fixture-private");
      expect(unrelated.read().toString()).not.toContain('"output"');
      await rpc.connect();
      const attached = await rpc.call("session.attach", { sessionId: id, view: "conversation" });
      expect(attached).toMatchObject({ output: initial.output });
      expect(JSON.stringify(attached)).not.toContain("fixture-private");
      const events: unknown[] = [];
      rpc.onEvent((event) => events.push(event));
      const retry = {
        ...plan,
        attempt: 2,
        outputTokens: 2048,
        targetTokens: 2048,
        basis: "length",
      };
      store.appendEvent(id, run, "CONTEXT_USAGE_PLANNED", retry);
      await vi.waitFor(() => expect(feed.readableLength).toBeGreaterThan(0));
      const update = JSON.parse(feed.read().toString().slice(6));
      expect(update).toMatchObject({
        messages: false,
        project: false,
        output: { plan: retry, retryStarted: true },
      });
      await vi.waitFor(() =>
        expect(events.at(-1)).toMatchObject({
          payload: { event: { payload: { output: update.output } } },
        }),
      );
      // A malformed historical record must be visible as unavailable and stay out of the UI.
      store.appendEvent(id, run, "CONTEXT_USAGE_PLANNED", {
        ...retry,
        privateText: "fixture-private",
      });
      await vi.waitFor(() => expect(feed.readableLength).toBeGreaterThan(0));
      expect(JSON.parse(feed.read().toString().slice(6)).output).toBeNull();
      await vi.waitFor(() =>
        expect(events.at(-1)).toMatchObject({ payload: { event: { payload: { output: null } } } }),
      );
      expect(JSON.stringify(events)).not.toContain("fixture-private");
      expect(unrelated.readableLength).toBe(0);
      expect(store.sessionMessages(id).messages).toHaveLength(0);
    } finally {
      rpc.close();
      feed.destroy();
      unrelated.destroy();
      await app.close();
    }
  });

  it("attaches sessions, streams events, and executes reverse LSP capability calls", async () => {
    const app = createApp(fixture.settings, new FakePlanningModel());
    const created = await app.inject({
      method: "POST",
      url: "/v1/sessions",
      payload: { repoId: "demo" },
    });
    const session = created.json<{ id: string }>();
    await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/plan`,
      payload: { objective: "Enable local node execution" },
    });
    await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/approval`,
      payload: { approved: true, planSeq: app.services.store.currentPlanSeq(session.id) },
    });
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const socket = new WebSocket(`${address.replace(/^http/, "ws")}/v1/ws`);
    const handlers = new Map<number, (response: JsonRpcResponse) => void>();
    let nextId = 1;
    socket.on("message", (data) => {
      const decoded = JSON.parse(data.toString()) as Record<string, unknown>;
      if (
        decoded.method === "node.ide_query" &&
        (typeof decoded.id === "number" || typeof decoded.id === "string")
      ) {
        socket.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: decoded.id,
            result: { operation: "getDiagnostics", diagnostics: [] },
          }),
        );
        return;
      }
      if (
        decoded.method === "node.exec_sandbox" &&
        (typeof decoded.id === "number" || typeof decoded.id === "string")
      ) {
        socket.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: decoded.id,
            result: { exitCode: 0, stdout: "ok", stderr: "" },
          }),
        );
        return;
      }
      if (
        decoded.method === "node.lsp_refactor" &&
        (typeof decoded.id === "number" || typeof decoded.id === "string")
      ) {
        socket.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: decoded.id,
            result: {
              action: "rename_symbol",
              files: ["file:///workspace/src/example.ts"],
            },
          }),
        );
        return;
      }
      if (decoded.jsonrpc === "2.0" && typeof decoded.id === "number") {
        handlers.get(decoded.id)?.(decoded as JsonRpcResponse);
      }
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    const request = (method: string, params: Record<string, unknown>) =>
      new Promise<JsonRpcResponse>((resolve) => {
        const id = nextId++;
        handlers.set(id, resolve);
        socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      });

    expect((await request("session.refinement", { sessionId: session.id })).error).toBeDefined();
    const attached = await request("session.attach", { sessionId: session.id });
    expect((await request("session.refinement", { sessionId: session.id })).result).toBeNull();
    expect(attached.error).toBeUndefined();
    expect(attached.result).toMatchObject({
      session: { id: session.id },
      taskRoute: {
        sessionId: session.id,
        steps: expect.any(Array),
      },
    });
    const registered = await request("node.register", {
      nodeId: "vscode-test-node",
      sessionId: session.id,
    });
    expect(registered.result).toMatchObject({ registered: true });

    const runId = app.services.store.createAgentRun({
      sessionId: session.id,
      role: "explorer",
      modelId: "rpc-test",
      worktreePath: app.services.store.getSession(session.id).worktreePath,
    });
    const scoped = app.services.pluginBus.scoped({
      sessionId: session.id,
      agentRunId: runId,
      role: "explorer",
      groups: ["lsp"],
    });
    await expect(
      scoped.execute(
        {
          id: randomUUID(),
          name: "lsp.call",
          group: "lsp",
          arguments: { method: "getDiagnostics", parameters: {} },
        },
        {
          sessionId: session.id,
          agentRunId: runId,
          objective: "diagnostics",
          systemPrompt: "test",
          observations: [],
          artifacts: {},
        },
      ),
    ).resolves.toEqual({ operation: "getDiagnostics", diagnostics: [] });

    const localExecution = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/node/exec_sandbox`,
      payload: { argv: ["npm", "test"] },
    });
    expect(localExecution.statusCode).toBe(200);
    expect(localExecution.json()).toEqual({ exitCode: 0, stdout: "ok", stderr: "" });

    const refactored = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/node/lsp_refactor`,
      payload: {
        action: "rename_symbol",
        filePath: "file:///workspace/src/example.ts",
        line: 1,
        character: 2,
        newName: "renamed",
      },
    });
    expect(refactored.statusCode).toBe(200);
    expect(refactored.json()).toMatchObject({
      action: "rename_symbol",
      files: ["file:///workspace/src/example.ts"],
    });

    socket.close();
    await new Promise<void>((resolve) => socket.once("close", () => resolve()));
    await app.close();
  });
});
