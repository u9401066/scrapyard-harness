import "./synthetic-directory.js";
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
  const pending = {
    sessionId: id,
    prompt: [{ type: "text", text: "pending" }],
    _meta: { clientMessageId: randomUUID() },
  };
  const waiting = c.request("session/prompt", pending);
  await vi.waitFor(() => expect(mock).toHaveBeenCalledOnce());
  const other = await connect(token);
  await other.init();
  await other.request("session/load", { ...workspace, sessionId: id });
  await other.request("session/cancel", { sessionId: id });
  expect((await other.ask(id, "overlap")).error?.code).toBe(-32000);
  expect((await other.request("session/prompt", pending)).error?.code).toBe(-32000);
  c.connection.send(
    JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: id } }),
  );
  expect((await waiting).result).toEqual({ stopReason: "cancelled" });
  expect(c.updates).toHaveLength(0);
  expect(app.services.store.sessionMessages(id).messages.at(-1)?.payload.failed).toBe(true);
  mock.mockRejectedValue(new Error("unexpected retry"));
  expect((await other.request("session/prompt", pending)).error?.code).toBe(-32000);
  expect(mock).toHaveBeenCalledOnce();
  expect(app.services.store.sessionMessages(id).messages).toHaveLength(2);
});

it("[acp.idempotency] scopes prompt receipts to the device and session across reconnect and promotion", async () => {
  const { app, issue, connect } = await setup();
  const { token } = await issue("demo");
  const first = await connect(token);
  await first.init();
  const sessionId = await first.create();
  const secondId = await first.create();
  const other = await connect((await issue("demo")).token);
  await other.init();
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () =>
      Response.json({ choices: [{ message: { content: "synthetic response" } }] }),
    );
  const ask = (clientMessageId: string, text: string, id = sessionId) => ({
    sessionId: id,
    prompt: [{ type: "text", text }],
    _meta: { clientMessageId },
  });
  const request = ask("client:1", "same words");
  const done = { stopReason: "end_turn" };
  expect((await first.request("session/prompt", request)).result).toEqual(done);
  first.connection.close();
  const again = await connect(token);
  await again.init();
  await again.request("session/load", { ...workspace, sessionId });
  const replay = () => again.request("session/prompt", request);
  expect((await replay()).result).toEqual(done);
  expect(fetch).toHaveBeenCalledOnce();
  expect(JSON.stringify(again.updates.at(-1))).toContain("synthetic response");
  expect((await other.request("session/prompt", request)).error?.code).toBe(-32002);
  expect((await again.request("session/prompt", ask("client:1", "changed"))).error?.code).toBe(
    -32602,
  );
  for (const bad of ["", "one two", "x".repeat(129), "bad\n", null, 42]) {
    expect(
      (await again.request("session/prompt", { ...request, _meta: { clientMessageId: bad } })).error
        ?.code,
    ).toBe(-32602);
  }
  expect((await again.request("session/prompt", ask("client:2", "same words"))).result).toEqual(
    done,
  );
  await again.request("session/load", { ...workspace, sessionId: secondId });
  expect(
    (await again.request("session/prompt", ask("client:1", "same words", secondId))).result,
  ).toEqual(done);
  expect(fetch).toHaveBeenCalledTimes(3);
  const { store, engine, multiAgent } = app.services;
  const plan = vi.spyOn(engine, "planForReview");
  const promote = () =>
    again.request("session/prompt", ask("client:3", "#project update greeting"));
  expect((await promote()).result).toEqual(done);
  expect((await promote()).result).toEqual(done);
  expect((await replay()).result).toEqual(done);
  expect(plan).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledTimes(3);
  const execute = vi.spyOn(multiAgent, "executeReadyTasks");
  const run = () => again.request("session/prompt", ask("client:4", "#run"));
  expect((await run()).error?.code).toBe(-32602);
  await engine.resolveApproval(sessionId, true, store.currentPlanSeq(sessionId));
  expect((await run()).result).toEqual(done);
  expect((await run()).result).toEqual(done);
  expect(execute).toHaveBeenCalledOnce();
  expect(store.sessionMessages(sessionId).messages).toHaveLength(8);
});

it("[acp.context] folds only identical, explicitly sourced background and never interprets it as a command", async () => {
  const { app, issue, connect } = await setup();
  const c = await connect((await issue("demo")).token);
  await c.init();
  const sessionId = await c.create();
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () =>
      Response.json({ choices: [{ message: { content: "synthetic" } }] }),
    );
  const user = (text: string) => ({ type: "text", text });
  const context = (text: string, sourceId = "source") => ({
    ...user(text),
    _meta: { scrapyardContext: { kind: "skill", sourceId } },
  });
  const send = (...prompt: Record<string, unknown>[]) =>
    c.request("session/prompt", { sessionId, prompt });
  const bg = context("same");
  expect((await send(bg, bg, context("same", "other"), user("same"), user("same"))).result).toEqual(
    { stopReason: "end_turn" },
  );
  expect(app.services.store.sessionMessages(sessionId).messages[0]?.payload.content).toBe(
    "same\nsame\nsame\nsame",
  );
  for (const blocks of [
    [bg],
    [bg, user("   ")],
    [bg, context("changed"), user("hello")],
    [context("bad", ""), user("hello")],
    [context("#project hidden"), user("hello")],
    [bg, user("#run")],
    [user("#status"), bg],
    [bg, user("/approve 1")],
  ])
    expect((await send(...blocks)).error?.code).toBe(-32602);
  expect(fetch).toHaveBeenCalledOnce();
  expect(app.services.store.getConversation(sessionId).executionMode).toBe("CHAT_ONLY");
  expect(app.services.store.sessionMessages(sessionId).messages).toHaveLength(2);
  // An untagged transport has no replay identity. Matching prose is not a retry.
  await send(user("identical"));
  await send(user("identical"));
  expect(fetch).toHaveBeenCalledTimes(3);
});
