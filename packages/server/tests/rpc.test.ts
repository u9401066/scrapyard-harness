import { randomUUID } from "node:crypto";
import type { JsonRpcResponse } from "@scrapyard/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/http/app.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

describe("VS Code JSON-RPC node", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
  });

  afterEach(async () => {
    await fixture.cleanup();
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
