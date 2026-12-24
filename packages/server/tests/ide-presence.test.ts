import { once } from "node:events";
import { type RpcSocket, ScrapyardRpcClient } from "@scrapyard/client";
import { idePresenceSchema, type WorkspaceUpdates } from "@scrapyard/protocol";
import { expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/http/app.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

async function fixture() {
  const fx = await fixtureWorkspace();
  const app = createApp(fx.settings, new FakePlanningModel());
  const { engine, store } = app.services;
  const a = (await engine.createSession("demo")).id;
  const b = (await engine.createSession()).id;
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const abort = new AbortController();
  const sockets = new Set<WebSocket>();
  async function connect(autoPong = true) {
    const socket = new WebSocket(`${address.replace(/^http/, "ws")}/v1/ws`, { autoPong });
    sockets.add(socket);
    const client = new ScrapyardRpcClient(socket.url, () => socket as unknown as RpcSocket);
    await client.connect();
    const attach = (sessionId: string, ide?: string, role = "viewer") =>
      client.call("session.attach", { sessionId, view: "conversation", role, ide });
    return { client, socket, attach };
  }
  async function feed(id?: string) {
    const response = await fetch(`${address}/v1/workspace/updates${id ? `?sessionId=${id}` : ""}`, {
      signal: abort.signal,
    });
    if (!response.body || !response.ok) throw new Error("Missing presence stream");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    return async (): Promise<WorkspaceUpdates> => {
      for (;;) {
        const end = buffer.indexOf("\n\n");
        if (end === -1) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error("Unexpected end of stream");
          buffer += chunk.value;
          continue;
        }
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (line.startsWith("data: ")) return JSON.parse(line.slice(6));
      }
    };
  }
  async function close() {
    abort.abort();
    for (const socket of sockets) socket.terminate();
    await app.close();
    await fx.cleanup();
  }
  return { app, store, a, b, connect, feed, close };
}

const empty = { viewers: 0, remoteViewers: 0, node: null };
const idle = {
  catalog: false,
  project: false,
  messages: false,
  route: false,
  review: false,
  operations: false,
};

it("[ide.presence] scopes transient IDE counts and node ownership to one active conversation", async () => {
  for (const invalid of [
    { ...empty, remoteViewers: 1 },
    { ...empty, node: "remote", viewers: 1 },
    { ...empty, node: "local", viewers: 1, remoteViewers: 1 },
    { ...empty, hostname: "private" },
  ])
    expect(idePresenceSchema.safeParse(invalid).success).toBe(false);
  const { store, a, b, connect, feed, close } = await fixture();
  try {
    const seq = [a, b].map((id) => store.latestEventSequence(id));
    const left = await feed(a),
      right = await feed(b);
    expect((await left()).ide).toEqual(empty);
    expect((await right()).ide).toEqual(empty);
    expect(await (await feed())()).not.toHaveProperty("ide");
    const local = await connect(),
      remote = await connect(),
      observer = await connect();
    const notices: unknown[] = [];
    observer.client.onEvent((event) => notices.push(event));
    await observer.client.call("session.attach", { sessionId: a, watchNodes: true });
    await expect(remote.attach(a, "private-name")).rejects.toThrow();
    await expect(remote.attach(a, "remote", "node")).rejects.toThrow();
    await local.attach(a, "local");
    expect(await left()).toEqual({ ...idle, ide: { ...empty, viewers: 1 } });
    await local.attach(a, "local");
    await remote.client.call("node.register", { nodeId: "private-id", sessionId: a });
    await expect(remote.attach(b, "remote", "node")).rejects.toThrow();
    await remote.attach(a, "remote", "node");
    const together = { viewers: 2, remoteViewers: 1, node: "remote" };
    expect(await left()).toEqual({ ...idle, ide: together });
    expect((await (await feed(a))()).ide).toEqual(together);
    await remote.attach(b, "remote");
    expect(await left()).toEqual({ ...idle, ide: { ...empty, viewers: 1 } });
    expect(await right()).toEqual({ ...idle, ide: { ...empty, viewers: 1, remoteViewers: 1 } });
    expect(await observer.client.call("session.list", {})).toMatchObject({
      nodes: [{ sessionIds: [] }],
    });
    await remote.client.call("node.register", { nodeId: "private-id", sessionId: b });
    expect(await observer.client.call("session.list", {})).toMatchObject({
      nodes: [{ sessionIds: [] }],
    });
    await remote.attach(b, "remote", "node");
    expect((await right()).ide).toEqual({ viewers: 1, remoteViewers: 1, node: "remote" });
    await remote.attach(b, "remote");
    expect((await right()).ide).toEqual({ viewers: 1, remoteViewers: 1, node: null });
    remote.client.close();
    expect((await right()).ide).toEqual(empty);
    local.client.close();
    expect((await left()).ide).toEqual(empty);
    expect(notices).toEqual([
      { event: "node.changed", payload: {} },
      { event: "node.changed", payload: {} },
    ]);
    expect([a, b].map((id) => store.latestEventSequence(id))).toEqual(seq);
  } finally {
    await close();
  }
});

it("[ide.heartbeat] expires a silent IDE, keeps an ordinary observer and binds replies to the active socket", async () => {
  const { a, app, connect, feed, close } = await fixture();
  try {
    const next = await feed(a);
    await next();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const owner = await connect(false),
      observer = await connect(false);
    await observer.attach(a);
    await owner.client.call("node.register", { nodeId: "owner", sessionId: a });
    await owner.attach(a, "local", "node");
    expect((await next()).ide).toEqual({ viewers: 1, remoteViewers: 0, node: "local" });
    const query = () =>
      app
        .inject({
          method: "POST",
          url: `/v1/sessions/${a}/node/ide_query`,
          payload: { operation: "getDiagnostics" },
        })
        .then((response) => response);
    const first = once(owner.socket, "message");
    const answer = query();
    const [message] = await first;
    const id = JSON.parse(message.toString()).id;
    observer.socket.send(JSON.stringify({ jsonrpc: "2.0", id, result: { from: "observer" } }));
    await observer.client.call("session.list", {});
    owner.socket.send(JSON.stringify({ jsonrpc: "2.0", id, result: { from: "owner" } }));
    expect((await answer).json()).toEqual({ from: "owner" });
    const second = once(owner.socket, "message");
    const interrupted = query();
    await second;
    const lost = once(owner.socket, "close");
    await vi.advanceTimersByTimeAsync(40_001);
    await lost;
    expect((await interrupted).statusCode).not.toBe(200);
    expect((await next()).ide).toEqual(empty);
    expect(await observer.client.call("session.list", {})).toMatchObject({ nodes: [] });
  } finally {
    vi.useRealTimers();
    await close();
  }
});
