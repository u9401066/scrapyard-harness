import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { AcpClient } from "@scrapyard/client/acp";
import type { JsonRpcResponse } from "@scrapyard/protocol";
import type { AcpNotification } from "@scrapyard/protocol/acp";
import { afterEach, expect, it, vi } from "vitest";
import { AcpAccess } from "../src/acp/access.js";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function setup(locked = true) {
  const fx = await fixtureWorkspace();
  cleanups.push(fx.cleanup);
  const app = createApp(
    { ...fx.settings, ...(locked ? { apiToken: randomUUID() } : {}) },
    new FakePlanningModel(),
    new FakeAgentModel(),
  );
  cleanups.push(() => app.close());
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const pair = async () => {
    const res = await app.inject({ method: "POST", url: "/v1/acp/pair" });
    expect(res.statusCode).toBe(200);
    return res.json<{ code: string; proof: string }>();
  };
  const client = new AcpClient(origin);
  const access = new AcpAccess(app.services.store.database);
  const issue = async (repo?: string) => {
    const { code, proof } = await client.pair();
    access.approve(code, repo);
    const grant = await client.redeem(proof);
    if (!grant) throw new Error("Pair failed");
    return grant;
  };
  const connect = async (token: string) => {
    let id = 0;
    const incoming = new Map<number, (frame: JsonRpcResponse) => void>();
    const updates: AcpNotification["params"][] = [];
    let closed = false;
    const connection = await client.connect(
      token,
      (line) => {
        const frame = JSON.parse(line);
        if (frame.method === "session/update") updates.push(frame.params);
        else incoming.get(frame.id)?.(frame);
      },
      () => {
        closed = true;
      },
    );
    cleanups.push(connection.close);
    function request(method: string, params: Record<string, unknown>) {
      const key = ++id;
      const result = new Promise<JsonRpcResponse>((resolve) => incoming.set(key, resolve));
      connection.send(JSON.stringify({ jsonrpc: "2.0", id: key, method, params }));
      return result.finally(() => incoming.delete(key));
    }
    async function init() {
      const res = await request("initialize", { protocolVersion: 1, clientCapabilities: {} });
      expect(res.result).toMatchObject({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
      });
    }
    async function create() {
      const res = await request("session/new", workspace);
      return (res.result as { sessionId: string }).sessionId;
    }
    const ask = (sessionId: string, text: string) =>
      request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
    return { request, init, create, ask, updates, connection, closed: () => closed };
  };
  return { app, fx, origin, pair, client, access, issue, connect };
}
const workspace = { cwd: "/desktop/synthetic", mcpServers: [] };

it("[acp.grant] keeps chat pairing separate and single use, even without an API token", async () => {
  for (const locked of [true, false]) {
    const { app, client, access, pair, connect } = await setup(locked);
    const db = app.services.store.database;
    const { code, proof } = await pair();
    expect(code).toMatch(/^CHAT-[A-F0-9]{10}$/);
    expect(await client.redeem(proof)).toBeNull();
    expect(() => WebAccess.approve(db, code)).toThrow();
    expect(() => WebAccess.approve(db, code, "observer")).toThrow();
    expect(new WebAccess(db).redeem(proof)).toEqual({ state: "expired" });
    access.approve(code);
    expect(() => access.approve(code, "demo")).toThrow();
    const grant = await client.redeem(proof);
    expect(grant?.repoId).toBeNull();
    if (!grant) throw Error("Missing grant");
    const token = grant.token;
    expect(JSON.stringify(db.prepare("SELECT * FROM acp_devices").all())).not.toContain(token);
    await expect(client.redeem(proof)).rejects.toThrow(/410/);
    const headers = { authorization: "Bearer " + token };
    for (const url of ["/v1/sessions", "/v1/observer/tasks", "/v1/web/device"]) {
      expect((await app.inject({ url, headers })).statusCode).toBe(401);
    }
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/acp/pair",
          headers: { origin: "https://untrusted.test" },
        })
      ).statusCode,
    ).toBe(403);
    const channel = await connect(token);
    await channel.init();
    const id = await channel.create();
    expect((await channel.ask(id, "#project hello")).error?.code).toBe(-32602);
    expect(app.services.store.getConversation(id).executionMode).toBe("CHAT_ONLY");
    await client.revoke(token);
    await client.revoke(token);
    channel.connection.send(
      JSON.stringify({ jsonrpc: "2.0", id: 42, method: "session/new", params: workspace }),
    );
    await vi.waitFor(() => expect(channel.closed()).toBe(true));
    expect(app.services.store.listConversations()).toHaveLength(1);
    await expect(connect(token)).rejects.toThrow();
  }
});

it("[acp.boundary] requires initialization, a paired workspace and text-only inputs", async () => {
  const { app, connect, issue, access } = await setup();
  expect(() => new AcpClient("http://lan.example.test")).toThrow();
  const { token } = await issue("demo");
  const c = await connect(token);
  expect((await c.request("session/new", workspace)).error).toBeDefined();
  await c.init();
  for (const bad of [
    { cwd: "relative" },
    { mcpServers: [{ name: "injected" }] },
    { repoId: "other" },
  ])
    expect((await c.request("session/new", { ...workspace, ...bad })).error?.code).toBe(-32602);
  const id = await c.create();
  const args = { sessionId: id, prompt: [{ type: "text", text: "never run" }] };
  for (const bad of [
    { autoApprove: true },
    { prompt: "hello" },
    { prompt: [{ type: "image", data: "abc" }] },
  ])
    expect((await c.request("session/prompt", { ...args, ...bad })).error?.code).toBe(-32602);
  expect((await c.request("approval/respond", { sessionId: id, approved: true })).error?.code).toBe(
    -32601,
  );
  const other = await connect((await issue("demo")).token);
  await other.init();
  expect((await other.request("session/load", { ...workspace, sessionId: id })).error?.code).toBe(
    -32002,
  );
  expect((await other.ask(id, "#status")).error?.code).toBe(-32002);
  expect(
    (await c.request("session/load", { ...workspace, cwd: "/different", sessionId: id })).error
      ?.code,
  ).toBe(-32002);
  const web = await app.services.engine.createSession();
  expect((await c.request("session/load", { ...workspace, sessionId: web.id })).error?.code).toBe(
    -32002,
  );
  expect(app.services.store.sessionMessages(id).messages).toHaveLength(0);
  app.services.store.database.prepare("UPDATE acp_devices SET expires_at=0").run();
  expect(access.get(token)).toBeUndefined();
  await expect(connect(token)).rejects.toThrow();
});

it("[acp.roundtrip] promotes one conversation, gates ACT, streams the plan and replays it without a second worktree", async () => {
  const { app, fx, issue, connect } = await setup();
  const { token } = await issue("demo");
  const c = await connect(token);
  await c.init();
  const id = await c.create();
  const { store, engine } = app.services;
  expect(store.getConversation(id).worktreePath).toBe("");
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    Response.json({ choices: [{ message: { content: "<think>private</think>hello" } }] }),
  );
  expect((await c.ask(id, "First question")).result).toEqual({ stopReason: "end_turn" });
  expect((await c.ask(id, "#project Update greeting")).result).toEqual({ stopReason: "end_turn" });
  const session = store.getSession(id);
  expect(session.status).toBe("WAITING_APPROVAL");
  expect(store.conversationBeforeBinding(id)).toContain("First question");
  for (const text of ["/act " + store.currentPlanSeq(id), "/approve 7", "#run"])
    expect((await c.ask(id, text)).error?.code).toBe(-32602);
  expect(store.getSession(id).workflowMode).toBe("PLAN");
  expect(c.updates.some(({ update }) => update.sessionUpdate === "plan")).toBe(true);
  expect(JSON.stringify(c.updates)).not.toContain("private");
  c.connection.close();
  const second = await connect(token);
  await second.init();
  expect((await second.request("session/load", { ...workspace, sessionId: id })).result).toEqual(
    {},
  );
  expect(
    second.updates.filter(({ update }) => update.sessionUpdate === "user_message_chunk"),
  ).toHaveLength(2);
  expect(second.updates.every((u) => u.sessionId === id)).toBe(true);
  expect(store.getSession(id).worktreePath).toBe(session.worktreePath);
  expect(store.listConversations()).toHaveLength(1);
  const seq = store.currentPlanSeq(id);
  await expect(engine.resolveApproval(id, true, seq + 1)).rejects.toThrow();
  await engine.resolveApproval(id, true, seq);
  expect((await second.ask(id, "#run")).result).toEqual({ stopReason: "end_turn" });
  expect(store.listTasks(id).map((t) => t.status)).toEqual(["DONE"]);
  expect(JSON.stringify(second.updates.at(-1))).toContain("STEPS_DONE");
  expect((await second.ask(id, "#run")).error?.code).toBe(-32602);
  expect(await readFile(session.worktreePath + "/hello.txt", "utf8")).toBe("hello\nscrapyard\n");
  expect(await readFile(fx.repoPath + "/hello.txt", "utf8")).toBe("hello\n");
  expect(store.listCheckpoints(id).length).toBeGreaterThan(0);
});

it("[acp.cancel] cancels only the initiating turn and refuses overlapping prompts", async () => {
  const { app, issue, connect } = await setup();
  const { token } = await issue();
  const c = await connect(token);
  await c.init();
  const id = await c.create();
  const mock = vi.spyOn(globalThis, "fetch").mockImplementationOnce(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );
  const waiting = c.ask(id, "pending");
  await vi.waitFor(() => expect(mock).toHaveBeenCalledOnce());
  const other = await connect(token);
  await other.init();
  await other.request("session/load", { ...workspace, sessionId: id });
  await other.request("session/cancel", { sessionId: id });
  expect((await other.ask(id, "overlap")).error?.code).toBe(-32000);
  c.connection.send(
    JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: id } }),
  );
  expect((await waiting).result).toEqual({ stopReason: "cancelled" });
  expect(c.updates).toHaveLength(0);
  expect(app.services.store.sessionMessages(id).messages.at(-1)?.payload.failed).toBe(true);
});
