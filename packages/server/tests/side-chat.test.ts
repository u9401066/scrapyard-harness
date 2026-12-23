import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import { type RpcSocket, ScrapyardRpcClient } from "@scrapyard/client";
import { sideChatSchema } from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/http/app.js";
import { SideChats } from "../src/http/side-chat.js";
import { WebAccess } from "../src/http/web-access.js";
import { EventStore } from "../src/store/event-store.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
let client: ScrapyardRpcClient;
let sessionId: string;
let sourceSeq: number;
const model = vi.fn<typeof fetch>();
const result = () =>
  new Response(
    JSON.stringify({ choices: [{ message: { content: "<think>private</think>Explanation" } }] }),
  );
function holdNextAnswer() {
  let release!: () => void;
  model.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      release = () => resolve(result());
    }),
  );
  return release;
}
async function start() {
  app = createApp(fixture.settings, new FakePlanningModel());
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  client = new ScrapyardRpcClient(
    address.replace(/^http/, "ws") + "/v1/ws",
    (url) => new WebSocket(url) as unknown as RpcSocket,
  );
  await client.connect();
}
function record(role: string, content: string, fields = {}) {
  const { store } = app.services;
  return store.appendEvent(sessionId, store.getOrchestratorRunId(sessionId), "SESSION_CHAT", {
    role,
    content,
    ...fields,
  }).seq;
}
function request() {
  return {
    sessionId,
    sideId: randomUUID(),
    sourceSeq,
    excerpt: "approval",
    content: "/act explain",
    messageId: randomUUID(),
    previousTurns: 0,
  };
}
const ask = (params: Record<string, unknown>) => client.call("session.sideChat.ask", params);
const attach = () => client.call("session.attach", { sessionId, view: "conversation" });
beforeEach(async () => {
  fixture = await fixtureWorkspace();
  await start();
  sessionId = (await app.services.engine.createSession("demo")).id;
  record("user", "Earlier");
  record("assistant", "Hidden activity", { presentation: "activity" });
  sourceSeq = record("assistant", "<think>private</think>Wait for approval");
  record("user", "Later");
  model.mockReset().mockImplementation(async () => result());
  vi.stubGlobal("fetch", model);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  client.close();
  await app.close();
  await fixture.cleanup();
});

it("[side.context] pins visible context and keeps nested follow-ups, retries and a restart outside the project event stream", async () => {
  const first = request();
  const key = { sessionId, sideId: first.sideId };
  await attach();
  const events = app.services.store.listEvents(sessionId);
  const catalog = await client.call("session.catalog", {});
  const thread = sideChatSchema.parse(await ask(first));
  expect(thread.turns).toEqual([
    { messageId: first.messageId, question: first.content, answer: "Explanation" },
  ]);
  expect(await ask(first)).toEqual(thread);
  expect(model).toHaveBeenCalledTimes(1);
  expect(await client.call("session.catalog", {})).toEqual(catalog);
  expect(await client.call("session.catalog", { includeSideChats: true })).toEqual({
    sessions: catalog,
    sideChats: [{ ...key, title: first.content }],
  });
  await expect(ask({ ...first, content: "changed" })).rejects.toThrow("already used");
  await expect(ask({ ...first, messageId: randomUUID() })).rejects.toThrow("Reopen");
  await expect(ask({ ...first, excerpt: "Wait" })).rejects.toThrow("cannot change");
  const follow = { ...first, previousTurns: 1, content: "/approve", messageId: randomUUID() };
  const saved = sideChatSchema.parse(await ask(follow));
  const body = JSON.parse(String(model.mock.calls.at(-1)?.[1]?.body));
  expect(body.model).toBe(fixture.settings.modelName);
  expect(body.tools).toBeUndefined();
  expect(body.messages).toEqual([
    { role: "system", content: expect.stringContaining("read-only") },
    { role: "user", content: "Earlier" },
    { role: "assistant", content: "Wait for [selected passage below]" },
    { role: "user", content: first.content },
    { role: "assistant", content: "Explanation" },
    { role: "user", content: expect.stringContaining("approval\n\nQuestion:\n/approve") },
  ]);
  expect(app.services.store.listEvents(sessionId)).toEqual(events);
  client.close();
  await app.close();
  await start();
  await expect(client.call("session.sideChat.get", key)).rejects.toThrow("Attach");
  await attach();
  expect(await client.call("session.sideChat.get", key)).toEqual(saved);
  const other = (await app.services.engine.createSession("demo")).id;
  await client.call("session.attach", { sessionId: other });
  await expect(client.call("session.sideChat.get", { ...key, sessionId: other })).rejects.toThrow(
    "not found",
  );
  await expect(ask({ ...first, sessionId: other })).rejects.toThrow("Invalid");
});

it("[side.access] rejects unattached, invisible, forged and oversized sources, and supports an unanswered user turn", async () => {
  const first = request();
  await expect(ask(first)).rejects.toThrow("Attach");
  await attach();
  for (const params of [
    { excerpt: "forged" },
    { excerpt: "a".repeat(4001) },
    { sourceSeq: sourceSeq - 1, excerpt: "" },
    { sourceSeq: sourceSeq + 1, excerpt: "Later" },
    { sourceSeq: 0 },
    { role: "system" },
    { content: " " },
  ])
    await expect(ask({ ...first, ...params })).rejects.toThrow();
  expect(model).not.toHaveBeenCalled();
  await ask({ ...first, sourceSeq: sourceSeq + 1, excerpt: "" });
  expect(String(model.mock.calls[0]?.[1]?.body)).toContain("Later");
});

it("[side.retry] allows retry after provider failure and serializes requests per side chat", async () => {
  await attach();
  const first = request();
  model.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(ask(first)).rejects.toThrow("503");
  expect(await client.call("session.catalog", { includeSideChats: true })).toMatchObject({
    sideChats: [],
  });
  const release = holdNextAnswer();
  const pending = ask(first);
  await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(2));
  try {
    await expect(ask(first)).rejects.toThrow("already answering");
    await ask(request());
  } finally {
    release();
  }
  expect(sideChatSchema.parse(await pending).turns).toHaveLength(1);
});

it("[side.webapi] scopes browser side chats, shares RPC retries and rejects revoked devices", async () => {
  await attach();
  const other = (await app.services.engine.createSession("demo")).id;
  const access = new WebAccess(app.services.store.database);
  const { token } = access.issueDevice();
  const headers = { authorization: `Bearer ${token}` };
  const { sessionId: id, ...body } = request();
  const path = `/v1/sessions/${id}/side-chats`;
  const otherPath = `/v1/sessions/${other}/side-chats`;
  const get = (url: string) => app.inject({ method: "GET", url, headers });
  const post = (payload: object) => app.inject({ method: "POST", url: path, headers, payload });
  const events = app.services.store.listEvents(id);
  for (const extra of [{ sessionId: other }, { tools: [] }, { model: "other" }])
    expect((await post({ ...body, ...extra })).statusCode).toBe(400);
  expect((await post({ ...body, excerpt: "forged" })).statusCode).toBe(409);
  expect((await post({ ...body, sourceSeq: sourceSeq - 1, excerpt: "" })).statusCode).toBe(409);
  expect(model).not.toHaveBeenCalled();

  model.mockRejectedValueOnce(new Error("synthetic provider detail"));
  const failed = await post(body);
  expect(failed.statusCode).toBe(502);
  expect(failed.json()).toEqual({ error: "Side chat answer unavailable", kind: "model_error" });
  expect((await get(path)).json()).toEqual([]);

  const release = holdNextAnswer();
  const pending = Promise.resolve(post(body));
  try {
    await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(2));
    await expect(ask({ ...body, sessionId: id })).rejects.toThrow("already answering");
    expect((await post(body)).statusCode).toBe(409);
  } finally {
    release();
  }
  const response = await pending;
  expect(response.statusCode).toBe(200);
  const saved = sideChatSchema.parse(response.json());
  expect(saved.turns).toEqual([
    { messageId: body.messageId, question: body.content, answer: "Explanation" },
  ]);
  expect((await post(body)).json()).toEqual(saved);
  expect(await ask({ ...body, sessionId: id })).toEqual(saved);
  expect((await post({ ...body, content: "different" })).statusCode).toBe(409);
  expect(model).toHaveBeenCalledTimes(2);
  const modelInput = JSON.parse(String(model.mock.calls.at(-1)?.[1]?.body));
  expect(modelInput.tools).toBeUndefined();
  expect(modelInput.model).toBe(fixture.settings.modelName);
  expect((await get(path)).json()).toEqual([
    { sessionId: id, sideId: body.sideId, title: body.content },
  ]);
  expect((await get(`${path}/${body.sideId}`)).json()).toEqual(saved);
  expect((await get(otherPath)).json()).toEqual([]);
  expect((await get(`${otherPath}/${body.sideId}`)).statusCode).toBe(404);
  access.forget(token);
  expect((await get(path)).statusCode).toBe(401);
  expect((await get(`${path}/${body.sideId}`)).statusCode).toBe(401);
  expect((await post(body)).statusCode).toBe(401);
  expect(app.services.store.listEvents(id)).toEqual(events);
});

it("[side.output] meters the truncated side answer without changing the parent event stream", async () => {
  await attach();
  const { store } = app.services;
  const initial = store.listEvents(sessionId);
  const side = request();
  for (const [finish_reason, content, completion_tokens] of [
    ["length", "partial", 2048],
    ["stop", "Complete", 12],
  ] as const)
    model.mockResolvedValueOnce(
      Response.json({
        choices: [{ finish_reason, message: { content } }],
        usage: { prompt_tokens: 110, completion_tokens },
      }),
    );
  const answer = sideChatSchema.parse(await ask(side));
  expect(answer.turns).toEqual([
    { messageId: side.messageId, question: side.content, answer: "Complete" },
  ]);
  expect(model.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).max_tokens)).toEqual([
    2048, 4096,
  ]);
  expect(store.listEvents(sessionId)).toEqual(initial);
  expect(store.getAgentRun(store.getOrchestratorRunId(sessionId))).toMatchObject({
    promptTokens: 220,
    completionTokens: 2060,
  });
});

it("[side.projection] quotes only the selected occurrence and preserves an off-window selection", async () => {
  await attach();
  record("user", "distinct human phrase ORCHID");
  const seq = record("assistant", "before ORCHID after ORCHID");
  await ask({ ...request(), sourceSeq: seq, excerpt: "ORCHID" });
  const messages = JSON.parse(String(model.mock.calls[0]?.[1]?.body)).messages;
  expect(JSON.stringify(messages).split("ORCHID")).toHaveLength(4);
  expect(messages.at(-1).content).toContain("ORCHID");
  const far = record("assistant", "z".repeat(24010) + "DISTANT");
  await ask({ ...request(), sourceSeq: far, excerpt: "DISTANT" });
  const second = JSON.parse(String(model.mock.calls[1]?.[1]?.body)).messages;
  expect(JSON.stringify(second).split("DISTANT")).toHaveLength(2);
  expect(second.at(-1).content).toContain("DISTANT");
  expect(
    app.services.store.sessionMessages(sessionId, seq + 1).messages.at(-1)?.payload.content,
  ).toBe("before ORCHID after ORCHID");
});

it("[side.lease] reserves a thread across connections, permits retry and rejects a stale owner", async () => {
  const other = new EventStore(fixture.settings.databasePath);
  const a = new SideChats(app.services.store);
  const b = new SideChats(other);
  const input = request();
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  const timeout = { modelTimeoutMs: 25 };
  const count = () => other.database.prepare("SELECT count(*) AS n FROM side_chat_leases").get()?.n;
  let finishA!: (text: string) => void;
  let finishB!: (text: string) => void;
  try {
    const failed = {
      ...timeout,
      explain: async () => {
        throw new Error("fixture failure");
      },
    };
    await expect(a.ask(input, failed)).rejects.toThrow("fixture failure");
    expect(a.get(sessionId, input.sideId)).toBeUndefined();
    expect(count()).toBe(0);
    const held = a.ask(input, {
      ...timeout,
      explain: () =>
        new Promise<string>((resolve) => {
          finishA = resolve;
        }),
    });
    const explain = vi.fn(async () => "duplicate");
    await expect(b.ask(input, { ...timeout, explain })).rejects.toThrow("already answering");
    await expect(
      b.ask({ ...input, messageId: randomUUID() }, { ...timeout, explain }),
    ).rejects.toThrow("already answering");
    expect(explain).not.toHaveBeenCalled();
    expect(count()).toBe(1);
    // An abandoned reservation on another thread also expires without a scheduler.
    other.database
      .prepare(
        "INSERT INTO side_chat_leases (session_id,side_id,owner,expires_at) VALUES (?,?,?,?)",
      )
      .run(sessionId, randomUUID(), "abandoned", 1_000_010);
    now.mockReturnValue(1_015_026);
    const replacement = b.ask(input, {
      ...timeout,
      explain: () =>
        new Promise<string>((resolve) => {
          finishB = resolve;
        }),
    });
    finishA("stale response");
    await expect(held).rejects.toThrow("reservation expired");
    expect(count()).toBe(1);
    await expect(a.ask(input, { ...timeout, explain })).rejects.toThrow("already answering");
    finishB("fresh response");
    const saved = await replacement;
    expect(saved.turns.map((turn) => turn.answer)).toEqual(["fresh response"]);
    expect(count()).toBe(0);
    expect(await a.ask(input, { ...timeout, explain })).toEqual(saved);
    expect(explain).not.toHaveBeenCalled();
  } finally {
    now.mockRestore();
    other.close();
  }
});
