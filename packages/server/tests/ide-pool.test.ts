// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { type RpcSocket, ScrapyardRpcClient } from "@scrapyard/client";
import {
  type IdePresence,
  type IdeProfile,
  ideNodeSchema,
  idePresenceSchema,
} from "@scrapyard/protocol";
import { expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { createApp } from "../src/http/app.js";
import { chooseNode } from "../src/http/ide-pool.js";
import { JsonRpcHost } from "../src/http/rpc.js";
import { createPlan, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

const python: IdeProfile = { tools: ["diagnostics", "navigation"], languages: ["python"] };
const ts: IdeProfile = {
  tools: ["diagnostics", "navigation", "refactor"],
  languages: ["typescript"],
};
const patch: IdeProfile = { tools: ["patch"], languages: [] };
const ok = { operation: "getDiagnostics", diagnostics: [] };

function gate() {
  const signal = new EventEmitter();
  return { promise: once(signal, "release"), resolve: () => signal.emit("release") };
}

async function setup() {
  const fx = await fixtureWorkspace();
  const app = createApp(fx.settings, new FakePlanningModel());
  const { engine, store, backend } = app.services;
  const a = await engine.createSession("demo"),
    b = await engine.createSession("demo");
  const host = new JsonRpcHost(app.services);
  const ws = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  ws.on("connection", (s) => host.attach(s));
  await once(ws, "listening");
  const address = ws.address();
  if (!address || typeof address === "string") throw Error("Missing test socket");
  const url = `ws://127.0.0.1:${address.port}/`;
  let latest: IdePresence = { viewers: 0, remoteViewers: 0, node: null };
  const unsubscribe = host.subscribeIde(a.id, (p) => {
    latest = idePresenceSchema.parse(p);
  });
  const pool = () => latest.pool ?? [];
  async function connect() {
    const socket = new WebSocket(url);
    const client = new ScrapyardRpcClient(url, () => socket as unknown as RpcSocket);
    await client.connect();
    const nodeId = randomUUID();
    const register = (profile?: IdeProfile, worktreePath = a.worktreePath) =>
      client.call("node.register", {
        nodeId,
        sessionId: a.id,
        ...(profile ? { profile, worktreePath } : {}),
      });
    const attach = (role = "node", ide = "local") =>
      client.call("session.attach", { sessionId: a.id, role, ide, view: "conversation" });
    return { socket, client, register, attach, nodeId };
  }
  async function node(profile?: IdeProfile, ide = "local") {
    const conn = await connect();
    await conn.register(profile);
    await conn.attach("node", ide);
    return conn;
  }
  async function close() {
    unsubscribe();
    for (const socket of ws.clients) socket.terminate();
    host.close();
    await new Promise<void>((resolve) => ws.close(() => resolve()));
    await app.close();
    await fx.cleanup();
  }
  return { a, b, host, engine, backend, store, connect, node, pool, close };
}

it("[ide.pool] routes a single request by capability, language, idle state and measured RTT in stable order", async () => {
  const demand = { tool: "diagnostics", legacy: false } as const;
  const first = { key: "first", profile: python, active: null, latencyMs: 25 };
  const second = { ...first, key: "second", latencyMs: 10 };
  expect(chooseNode([first, second], demand)).toBe(second);
  expect(chooseNode([first, { ...second, latencyMs: 25 }], demand)).toBe(first);
  const { a, host, node, pool, close } = await setup();
  try {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const py = await node(python),
      js = await node(ts, "remote"),
      legacy = await node();
    expect(pool()).toHaveLength(2);
    expect(pool().every((entry) => entry.latencyMs === null)).toBe(true);
    await vi.advanceTimersByTimeAsync(20_001);
    await vi.waitFor(() => expect(pool().every((entry) => entry.latencyMs !== null)).toBe(true));
    expect(host.listConnectedNodes(a.id)).toHaveLength(3);
    expect(JSON.stringify(pool())).not.toContain(py.nodeId);
    const key = ideNodeSchema.parse(pool()[0]).key;
    const hold = gate();
    const pyHandler = vi.fn(async () => {
      await hold.promise;
      return ok;
    });
    const jsHandler = vi.fn(async (_params: Record<string, unknown>) => ok);
    const oldHandler = vi.fn(async () => ok);
    py.client.registerMethod("node.ide_query", pyHandler);
    js.client.registerMethod("node.ide_query", jsHandler);
    legacy.client.registerMethod("node.ide_query", oldHandler);
    const firstCall = host.checkNode(a.id, { language: "python" });
    await vi.waitFor(() => expect(pyHandler).toHaveBeenCalledOnce());
    expect(pool()[0]?.active).toBe("diagnostics");
    await expect(host.checkNode(a.id, { target: key })).rejects.toThrow();
    await expect(host.checkNode(a.id, { language: "python" })).rejects.toThrow();
    expect((await host.checkNode(a.id, {})).key).toBe(pool()[1]?.key);
    await host.callNode(a.id, "node.ide_query", {
      operation: "getDefinition",
      uri: "source.ts",
      line: 0,
      character: 1,
      language: "typescript",
    });
    expect(jsHandler).toHaveBeenLastCalledWith({
      operation: "getDefinition",
      uri: "source.ts",
      line: 0,
      character: 1,
    });
    await expect(
      host.callNode(a.id, "node.ide_query", {
        operation: "getHover",
        uri: "source.py",
        language: "typescript",
      }),
    ).rejects.toThrow();
    await expect(
      host.callNode(a.id, "node.lsp_refactor", { filePath: "source.py" }),
    ).rejects.toThrow();
    await expect(host.callNode(a.id, "node.exec_sandbox", {})).rejects.toThrow();
    expect(oldHandler).not.toHaveBeenCalled();
    hold.resolve();
    expect((await firstCall).key).toBe(key);
    expect(pool()[0]).toMatchObject({
      active: null,
      last: { tool: "diagnostics", outcome: "succeeded" },
    });
  } finally {
    await close();
    vi.useRealTimers();
  }
});

it("[ide.profile] binds profiles to the exact attached worktree, drops bad updates and redacts file activity", async () => {
  const { a, b, host, store, pool, connect, close } = await setup();
  try {
    const c = await connect();
    await expect(c.register(python, b.worktreePath)).rejects.toThrow();
    await c.register(python);
    await c.attach("viewer");
    const update = (profile: unknown, sessionId = a.id) =>
      c.client.call("node.profile", { sessionId, profile });
    await expect(update(ts)).rejects.toThrow();
    expect(pool()).toHaveLength(0);
    await c.register(python);
    await c.attach();
    const key = ideNodeSchema.parse(pool()[0]).key;
    await update(ts);
    expect(pool()[0]).toMatchObject({ ...ts, key });
    await expect(host.checkNode(a.id, { target: key, language: "python" })).rejects.toThrow();
    await expect(host.checkNode(b.id, { target: key })).rejects.toThrow();
    const activity = (sessionId: string, kind = "file_saved") =>
      c.client.call("node.activity", { sessionId, kind, detail: "private-name.ts" });
    await expect(activity(b.id)).rejects.toThrow();
    await expect(activity(a.id, "node_disconnected")).rejects.toThrow();
    await activity(a.id);
    expect(store.listEvents(a.id).at(-1)?.payload).toEqual({ kind: "file_saved" });
    await expect(update({ tools: ["patch"], languages: ["unknown"] })).rejects.toThrow();
    expect(pool()).toHaveLength(0);
    await expect(c.attach()).rejects.toThrow();
    await c.register(python);
    await c.attach();
    expect(pool()[0]?.key).not.toBe(key);
    await expect(update(ts, b.id)).rejects.toThrow();
    expect(pool()).toHaveLength(0);
  } finally {
    await close();
  }
});

it("[ide.check] validates diagnosis responses and reports only bounded counts with a session ticket", async () => {
  const { a, host, node, pool, close } = await setup();
  try {
    await node();
    await expect(host.checkNode(a.id, {})).rejects.toThrow();
    const ide = await node(python);
    const file = {
      uri: "file:///private/path.py",
      diagnostics: [0, 1, 2, 3, 1].map((severity) => ({ severity, message: "private-detail" })),
    };
    const handler = vi.fn(
      async (_input: Record<string, unknown>): Promise<unknown> => ({ ...ok, diagnostics: [file] }),
    );
    ide.client.registerMethod("node.ide_query", handler);
    const key = ideNodeSchema.parse(pool()[0]).key;
    const result = await host.checkNode(a.id, { target: key, language: "python" });
    expect(result).toEqual({ key, files: 1, errors: 1, warnings: 2, ms: expect.any(Number) });
    expect(handler).toHaveBeenCalledWith({ operation: "getDiagnostics", language: "python" });
    await expect(host.checkNode(a.id, { target: ide.nodeId })).rejects.toThrow();
    await expect(host.checkNode(a.id, { target: "bad" })).rejects.toThrow();
    for (const malformed of [
      null,
      {},
      { diagnostics: [] },
      { ...ok, diagnostics: [{}] },
      { ...ok, diagnostics: [{ ...file, diagnostics: [{ severity: 9 }] }] },
    ]) {
      handler.mockResolvedValueOnce(malformed);
      await expect(host.checkNode(a.id, { target: key })).rejects.toThrow();
      expect(pool()[0]?.last?.outcome).toBe("failed");
    }
    expect(JSON.stringify(pool())).not.toContain("private");
    const blocked = gate();
    handler.mockImplementationOnce(async () => {
      await blocked.promise;
      return ok;
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const sent = once(ide.socket, "message");
      const pending = expect(host.checkNode(a.id, { target: key })).rejects.toThrow();
      await sent;
      await vi.advanceTimersByTimeAsync(30_001);
      await pending;
      expect(pool()[0]?.last?.outcome).toBe("unknown");
      await expect(host.checkNode(a.id, { target: key })).rejects.toThrow();
    } finally {
      blocked.resolve();
      vi.useRealTimers();
    }
  } finally {
    await close();
  }
});

it("[ide.pin] reserves before checkpoint and never redispatches on target loss before or after send", async () => {
  const { a, host, engine, backend, store, node, pool, close } = await setup();
  try {
    const first = await node(patch),
      second = await node(patch);
    const key = ideNodeSchema.parse(pool()[0]).key;
    const secondApply = vi.fn(
      async (): Promise<{ ok: boolean; current?: boolean }> => ({ ok: true }),
    );
    second.client.registerMethod("node.apply_patch", secondApply);
    await engine.submitPlan(a.id, createPlan());
    await engine.resolveApproval(a.id, true, store.currentPlanSeq(a.id));
    await appendFile(join(a.worktreePath, "hello.txt"), "scrapyard\n");
    const pause = gate();
    const actual = backend.createCheckpoint.bind(backend);
    const cp = vi.spyOn(backend, "createCheckpoint").mockImplementationOnce(async (...args) => {
      await pause.promise;
      return actual(...args);
    });
    await expect(host.syncSessionToNode(a.id, randomUUID())).rejects.toThrow();
    await expect(
      second.client.call("session.sync_to_node", { sessionId: a.id, target: key }),
    ).rejects.toThrow();
    expect(cp).not.toHaveBeenCalled();
    const beforeSend = host.syncSessionToNode(a.id, key);
    await vi.waitFor(() => expect(cp).toHaveBeenCalledOnce());
    expect(pool()[0]?.active).toBe("patch");
    await expect(host.syncSessionToNode(a.id, key)).rejects.toThrow();
    first.socket.terminate();
    await vi.waitFor(() => expect(pool()).toHaveLength(1));
    pause.resolve();
    await expect(beforeSend).rejects.toThrow();
    await expect(host.syncSessionToNode(a.id, key)).rejects.toThrow();
    const third = await node(patch);
    const applied = vi.fn(async () => {
      third.socket.terminate();
      return { ok: true };
    });
    third.client.registerMethod("node.apply_patch", applied);
    await expect(third.client.call("session.sync_to_node", { sessionId: a.id })).rejects.toThrow();
    await vi.waitFor(() => expect(pool()).toHaveLength(1));
    expect(applied).toHaveBeenCalledOnce();
    expect(secondApply).not.toHaveBeenCalled();
    secondApply.mockResolvedValueOnce({ ok: false });
    await expect(host.syncSessionToNode(a.id)).rejects.toThrow();
    secondApply.mockResolvedValueOnce({ ok: true, current: true });
    await expect(host.syncSessionToNode(a.id)).resolves.toMatchObject({
      synced: true,
      current: true,
    });
    expect(secondApply).toHaveBeenCalledWith(
      expect.objectContaining({ checkpoint: expect.stringMatching(/^[0-9a-f]{40,64}$/) }),
    );
    expect(store.listEvents(a.id).some((e) => e.payload.kind === "sync_current")).toBe(true);
    expect(store.listEvents(a.id).some((e) => e.payload.kind === "sync_applied")).toBe(false);
  } finally {
    await close();
  }
});
