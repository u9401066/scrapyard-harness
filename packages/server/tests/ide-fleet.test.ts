// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { type RpcSocket, ScrapyardRpcClient } from "@scrapyard/client";
import { ideFleetSchema, type Session } from "@scrapyard/protocol";
import { expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { createPlan, fixtureWorkspace } from "./helpers.js";

async function setup() {
  const fx = await fixtureWorkspace();
  const admin = randomUUID();
  const app = createApp({ ...fx.settings, apiToken: admin });
  const { store, engine, backend } = app.services;
  const access = new WebAccess(store.database);
  const web = access.issueDevice().token;
  const observer = access.issueDevice("observer").token;
  const headers = (token: string) => ({ authorization: `Bearer ${token}` });
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const url = `${address.replace("http:", "ws:")}/v1/ws`;
  const sockets = new Set<ScrapyardRpcClient>();
  const a = await engine.createSession("demo");
  const b = await engine.createSession();
  async function connect() {
    const client = new ScrapyardRpcClient(
      url,
      (endpoint) => new WebSocket(endpoint, { headers: headers(admin) }) as unknown as RpcSocket,
    );
    sockets.add(client);
    await client.connect();
    return client;
  }
  async function attach(
    client: ScrapyardRpcClient,
    session: Session,
    role = "viewer",
    ide = "local",
  ) {
    return client.call("session.attach", {
      sessionId: session.id,
      view: "conversation",
      role,
      ide,
    });
  }
  async function node(session: Session, ide = "local") {
    const client = await connect();
    const nodeId = randomUUID();
    const registration = {
      nodeId,
      sessionId: session.id,
      worktreePath: session.worktreePath,
      profile: { tools: ["patch", "diagnostics"], languages: ["typescript"] },
    };
    await client.call("node.register", registration);
    await attach(client, session, "node", ide);
    return { client, registration };
  }
  const get = (token = web, query = "") =>
    app.inject({ url: `/v1/workspace/nodes${query}`, headers: headers(token) });
  async function fleet() {
    const res = await get();
    expect(res.statusCode).toBe(200);
    return ideFleetSchema.parse(res.json()).sessions;
  }
  const sync = async (target?: string) =>
    app.inject({
      method: "POST",
      url: `/v1/sessions/${a.id}/node/sync`,
      headers: headers(web),
      payload: { target },
    });
  async function prepare() {
    await engine.submitPlan(a.id, createPlan());
    await engine.resolveApproval(a.id, true, store.currentPlanSeq(a.id));
    await appendFile(join(a.worktreePath, "hello.txt"), "scrapyard\n");
  }
  async function close() {
    for (const client of sockets) client.close();
    await app.close();
    await fx.cleanup();
  }
  return {
    address,
    admin,
    access,
    web,
    observer,
    a,
    b,
    app,
    engine,
    store,
    backend,
    get,
    connect,
    attach,
    node,
    fleet,
    sync,
    prepare,
    close,
  };
}

it("[fleet.guard] serializes worktree changes across distinct IDE sockets before checkpointing", async () => {
  const { a, node, backend, prepare, close } = await setup();
  const gate = new EventEmitter();
  try {
    await prepare();
    const first = await node(a),
      second = await node(a, "remote");
    const entered = once(gate, "entered"),
      released = once(gate, "released");
    first.client.registerMethod("node.apply_patch", async () => {
      gate.emit("entered");
      await released;
      return { ok: true };
    });
    const other = vi.fn(async () => ({ ok: true }));
    second.client.registerMethod("node.apply_patch", other);
    const checkpoint = vi.spyOn(backend, "createCheckpoint");
    const active = first.client.call("session.sync_to_node", { sessionId: a.id });
    await entered;
    const competing = await second.client.call("session.sync_to_node", { sessionId: a.id }).then(
      () => true,
      () => false,
    );
    gate.emit("released");
    await expect(active).resolves.toMatchObject({ synced: true });
    expect(competing).toBe(false);
    expect(other).not.toHaveBeenCalled();
    expect(checkpoint).toHaveBeenCalledOnce();
    await expect(
      second.client.call("session.sync_to_node", { sessionId: a.id }),
    ).resolves.toMatchObject({ synced: true });
    expect(other).toHaveBeenCalledOnce();
  } finally {
    gate.emit("released");
    await close();
  }
});

it("[fleet.server] serves only active IDE projections to the approved workspace and never exposes identity", async () => {
  const {
    address,
    a,
    b,
    store,
    node,
    connect,
    attach,
    app,
    get,
    fleet,
    admin,
    access,
    observer,
    web,
    close,
  } = await setup();
  try {
    const monitor = await connect();
    await monitor.call("session.attach", { sessionId: a.id });
    expect(await fleet()).toEqual([]);
    store.organizeConversation(a.id, { action: "rename", title: "private title" }, "WEB");
    const { registration } = await node(a, "remote");
    const viewer = await connect();
    await attach(viewer, a);
    const other = await connect();
    await attach(other, b);
    const res = await get();
    expect(res.headers["cache-control"]).toContain("no-store");
    expect((await get(admin)).json()).toEqual(res.json());
    for (const hidden of [
      a.worktreePath,
      registration.nodeId,
      "private title",
      "sessionIds",
      "repoPath",
    ])
      expect(res.body).not.toContain(hidden);
    const { sessions } = ideFleetSchema.parse(res.json());
    expect(sessions).toHaveLength(2);
    expect(sessions).toContainEqual({
      sessionId: b.id,
      presence: { viewers: 1, remoteViewers: 0, node: null },
    });
    const current = sessions.find((row) => row.sessionId === a.id)?.presence;
    expect(current).toMatchObject({
      viewers: 2,
      remoteViewers: 1,
      node: "remote",
      pool: [{ location: "remote", ...registration.profile }],
    });
    const abort = new AbortController();
    try {
      const response = await fetch(`${address}/v1/workspace/updates?sessionId=${a.id}`, {
        signal: abort.signal,
        headers: { authorization: `Bearer ${web}` },
      });
      const data = await response.body?.pipeThrough(new TextDecoderStream()).getReader().read();
      expect(JSON.parse(data?.value?.slice(6) ?? "{}").ide).toEqual(current);
    } finally {
      abort.abort();
    }
    expect((await get(web, "?sessionId=arbitrary")).statusCode).toBe(400);
    expect((await get(admin, "?token=unused")).statusCode).toBe(400);
    expect((await get(observer)).statusCode).toBe(401);
    expect((await get(randomUUID())).statusCode).toBe(401);
    const raw = await app.inject({
      url: `/v1/sessions/${a.id}/nodes`,
      headers: { authorization: `Bearer ${web}` },
    });
    expect(raw.statusCode).toBe(401);
    await attach(other, a);
    expect(await fleet()).toMatchObject([{ sessionId: a.id, presence: { viewers: 3 } }]);
    other.close();
    viewer.close();
    await vi.waitFor(async () =>
      expect(await fleet()).toMatchObject([{ sessionId: a.id, presence: { viewers: 1 } }]),
    );
    access.forget(web);
    expect((await get()).statusCode).toBe(401);
  } finally {
    await close();
  }
});

it("[fleet.lifecycle] invalidates archived tickets, rejects stale owners and keeps the viewer after restore", async () => {
  const { a, app, web, node, store, attach, fleet, connect, close } = await setup();
  try {
    const { client, registration } = await node(a);
    const previous = (await fleet())[0]?.presence.pool?.[0]?.key;
    expect(previous).toBeTypeOf("string");
    const impostor = await connect();
    await expect(impostor.call("node.register", registration)).rejects.toThrow();
    await expect(attach(impostor, a, "node")).rejects.toThrow();
    const check = (target: string | undefined) =>
      app.inject({
        method: "POST",
        url: `/v1/sessions/${a.id}/node/check`,
        headers: { authorization: `Bearer ${web}` },
        payload: { target },
      });
    const sent = new EventEmitter();
    const entered = once(sent, "start"),
      release = once(sent, "release");
    client.registerMethod("node.ide_query", async () => {
      sent.emit("start");
      await release;
      return { operation: "getDiagnostics", diagnostics: [] };
    });
    const pending = check(previous).then((response) => response);
    await entered;
    store.organizeConversation(a.id, { action: "archive" }, "WEB");
    expect(await fleet()).toEqual([]);
    expect((await pending).statusCode).toBe(409);
    sent.emit("release");
    await expect(client.call("node.register", registration)).rejects.toThrow();
    store.organizeConversation(a.id, { action: "restore" }, "WEB");
    expect(await fleet()).toEqual([
      { sessionId: a.id, presence: { viewers: 1, remoteViewers: 0, node: null } },
    ]);
    await expect(attach(client, a, "node")).rejects.toThrow();
    await client.call("node.register", registration);
    await attach(client, a, "node");
    expect((await fleet())[0]?.presence.pool?.[0]?.key).not.toBe(previous);
    expect((await check(previous)).statusCode).toBe(409);
    client.close();
    await vi.waitFor(async () => expect(await fleet()).toEqual([]));
  } finally {
    await close();
  }
});

it("[fleet.revocation] checks the device grant again before applying a prepared sync", async () => {
  const { a, node, backend, access, web, prepare, sync, close } = await setup();
  try {
    await prepare();
    const { client } = await node(a);
    const patch = vi.fn(async () => ({ ok: true }));
    client.registerMethod("node.apply_patch", patch);
    const checkpoint = backend.createCheckpoint.bind(backend);
    vi.spyOn(backend, "createCheckpoint").mockImplementationOnce(async (...args) => {
      const created = await checkpoint(...args);
      access.forget(web);
      return created;
    });
    expect((await sync()).statusCode).toBe(401);
    expect(patch).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});
