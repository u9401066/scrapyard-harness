import { randomUUID } from "node:crypto";
import { type RpcSocket, ScrapyardRpcClient } from "@scrapyard/client";
import { sideChatSchema } from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/http/app.js";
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
    { role: "assistant", content: "Wait for approval" },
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
  let resolveGate: (response: Response) => void;
  const gate = new Promise<Response>((resolve) => {
    resolveGate = resolve;
  });
  model.mockReturnValueOnce(gate);
  const pending = ask(first);
  await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(2));
  try {
    await expect(ask(first)).rejects.toThrow("already answering");
    await ask(request());
  } finally {
    resolveGate!(result());
  }
  expect(sideChatSchema.parse(await pending).turns).toHaveLength(1);
});
