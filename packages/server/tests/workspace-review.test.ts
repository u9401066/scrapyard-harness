import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { type RpcSocket, ScrapyardRpcClient } from "@scrapyard/client";
import {
  type CheckpointReview,
  formatReviewNotes,
  maxSteeringLength,
  reviewRangeEnds,
  steeringRequestSchema,
} from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { diffLines } from "../src/http/workspace.js";
import {
  createPlan,
  FakeAgentModel,
  FakePlanningModel,
  fixtureWorkspace,
  helloPatch,
} from "./helpers.js";

let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
beforeEach(async () => {
  fixture = await fixtureWorkspace();
  app = createApp(fixture.settings, new FakePlanningModel());
});
afterEach(async () => {
  await app.close();
  await fixture.cleanup();
});

it("anchors comments to authorized session checkpoints and replays the same chat to IDE clients", async () => {
  const a = await app.services.engine.createSession("demo");
  const b = await app.services.engine.createSession("demo");
  const path = `/v1/sessions/${a.id}`;
  await app.services.engine.submitPlan(a.id, createPlan());
  await app.services.engine.resolveApproval(
    a.id,
    true,
    app.services.engine.store.currentPlanSeq(a.id),
  );
  await app.services.engine.applyPatch(a.id, helloPatch());
  const sha = app.services.store.listCheckpoints(a.id).at(-1)?.sha;
  const detail = await app.inject({ url: `${path}/review?sha=${sha}&file=hello.txt` });
  expect(detail.json().lines.at(-1)).toEqual({ text: "+scrapyard", old: null, new: 2 });
  const anchor = {
    sha,
    file: "hello.txt",
    side: "new",
    line: 2,
    content: "Use the project name here",
  };
  const post = (id: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: `/v1/sessions/${id}/review/comments`, payload });
  expect((await post(a.id, anchor)).statusCode).toBe(201);
  expect((await post(a.id, { ...anchor, side: "old" })).statusCode).toBe(409);
  expect((await post(b.id, anchor)).statusCode).not.toBe(201);
  expect(
    (await app.inject({ url: `${path}/review?sha=${sha}&file=hello.txt` })).json().comments,
  ).toEqual([anchor]);
  expect(
    (await app.inject({ method: "POST", url: `${path}/chat`, payload: { content: "/status" } }))
      .statusCode,
  ).toBe(200);
  const events = app.services.store.listEvents(a.id);
  expect(events.filter((e) => e.eventType === "SESSION_CHAT").map((e) => e.payload.role)).toEqual([
    "user",
    "assistant",
  ]);
  expect(events.find((e) => e.eventType === "REVIEW_COMMENTED")?.sourceClient).toBe("WEB");
  expect(app.services.engine.listSessions()).toHaveLength(2);
});

it("[checkpoint.ranges] returns only notes anchored to regular files in the requested checkpoint and validates both range ends", async () => {
  const session = await app.services.engine.createSession("demo");
  const id = session.id,
    path = "/v1/sessions/" + id;
  await app.services.engine.submitPlan(id, createPlan());
  await app.services.engine.resolveApproval(id, true, app.services.engine.store.currentPlanSeq(id));
  const patch =
    helloPatch() +
    "diff --git a/notes.txt b/notes.txt\nnew file mode 100644\n--- /dev/null\n+++ b/notes.txt\n@@ -0,0 +1,2 @@\n+first\n+second\n";
  expect((await app.services.engine.applyPatch(id, patch)).ok).toBe(true);
  const checkpoints = app.services.store.listCheckpoints(id);
  const sha = checkpoints.at(-1)?.sha;
  if (!sha) throw new Error("Expected a checkpoint");
  const note = {
    sha,
    file: "notes.txt",
    line: 1,
    endLine: 2,
    side: "new",
    content: "Use a heading",
  };
  const post = (changes: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: path + "/review/comments",
      payload: { ...note, ...changes },
    });
  expect((await post({ endLine: 3 })).statusCode).toBe(409);
  expect((await post({ line: 2, endLine: 1 })).statusCode).toBe(409);
  expect((await post({ side: "old" })).statusCode).toBe(409);
  const first = await post({});
  expect(first.statusCode).toBe(201);
  expect((await post({ file: "hello.txt", content: "Spell the name" })).statusCode).toBe(201);
  const store = app.services.store;
  store.appendEvent(
    id,
    store.getOrchestratorRunId(id),
    "REVIEW_COMMENTED",
    { ...note, file: "not-in-diff.txt", content: "unavailable" },
    { checkpointSha: sha },
  );
  const snapshot = (
    await app.inject({ url: path + "/review?sha=" + sha })
  ).json<CheckpointReview>();
  expect(snapshot.notes).toEqual([
    { ...note, seq: first.json().seq },
    expect.objectContaining({ file: "hello.txt", content: "Spell the name" }),
  ]);
  expect(
    (await app.inject({ url: path + "/review?sha=" + checkpoints.at(-2)?.sha })).json().notes,
  ).toEqual([]);
  const lines = diffLines("@@ -1,2 +1,2 @@\n same\n-old\n+new\n@@ -8 +8 @@\n end");
  expect(reviewRangeEnds(lines, "old", 1)).toEqual([1, 2]);
  expect(reviewRangeEnds(lines, "new", 1)).toEqual([1, 2]);
  expect(reviewRangeEnds(lines, "new", 2)).toEqual([2]);
  expect(reviewRangeEnds(lines, "new", 5)).toEqual([]);
});

it("[review.idempotent] commits one reviewed batch across writers, lost replies, consumption and restart", async () => {
  const { engine, store } = app.services;
  const { id } = await engine.createSession("demo");
  await engine.submitPlan(id, createPlan());
  await engine.resolveApproval(id, true, store.currentPlanSeq(id));
  expect((await engine.applyPatch(id, helloPatch())).ok).toBe(true);
  const sha = store.listCheckpoints(id).at(-1)?.sha;
  if (!sha) throw new Error("Expected a checkpoint");
  const url = `/v1/sessions/${id}`;
  const note = { sha, file: "hello.txt", side: "new" as const, line: 2, content: "Check the name" };
  const save = async (content: string) => {
    const reply = await app.inject({
      method: "POST",
      url: `${url}/review/comments`,
      payload: { ...note, content },
    });
    expect(reply.statusCode).toBe(201);
    return reply.json<{ seq: number }>().seq;
  };
  const first = await save(note.content);
  const second = await save("Check casing");
  const duplicate = await save("Check casing");
  const reviewBatch = { requestId: randomUUID(), sha, noteSeqs: [first, second] };
  const content = formatReviewNotes(sha, [note, { ...note, content: "Check casing" }]);
  const body = { sourceClient: "WEB", content, reviewBatch };
  const send = (payload: Record<string, unknown>, writer = app, session = id) =>
    writer.inject({ method: "POST", url: `/v1/sessions/${session}/steer`, payload });
  const writer = createApp(fixture.settings, new FakePlanningModel());
  try {
    await writer.ready();
    const [a, b] = await Promise.all([send(body), send(body, writer)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(a.json()).toEqual(b.json());
    expect(store.listSteering(id)).toEqual([a.json()]);
    const events = store.listEvents(id).filter((event) => event.eventType === "USER_STEERED");
    expect(events.map((event) => event.payload)).toEqual([{ ...body, steeringId: a.json().id }]);
    store.consumeSteering([a.json().id]);
  } finally {
    await writer.close();
  }
  const other = await engine.createSession("demo");
  expect((await send(body, app, other.id)).statusCode).not.toBe(200);
  expect(store.listSteering(other.id)).toHaveLength(0);
  const batch = (change: Record<string, unknown>) => ({
    ...body,
    reviewBatch: { ...reviewBatch, ...change },
  });
  const hidden = { ...note, file: "not-in-this-diff.txt" };
  const excluded = store.appendEvent(
    id,
    store.getOrchestratorRunId(id),
    "REVIEW_COMMENTED",
    hidden,
    { checkpointSha: sha },
  );
  // Identical displayed text from different event IDs is still a conflict.
  for (const conflict of [
    batch({ noteSeqs: [first, duplicate] }),
    batch({ sha: "f".repeat(40) }),
    { ...body, content: `${content} extra instruction` },
    batch({ requestId: randomUUID(), noteSeqs: [first, second + 1000] }),
    { ...batch({ requestId: randomUUID() }), content: "unrelated" },
    {
      ...batch({ requestId: randomUUID(), noteSeqs: [excluded.seq] }),
      content: formatReviewNotes(sha, [hidden]),
    },
  ])
    expect((await send(conflict)).statusCode).toBe(409);
  for (const invalid of [
    batch({ noteSeqs: [second, first] }),
    batch({ noteSeqs: [first, first] }),
    batch({ noteSeqs: [] }),
    batch({ requestId: "invalid" }),
    { ...body, sourceClient: "VSCODE" },
    { ...body, content: "x".repeat(maxSteeringLength + 1) },
  ])
    expect((await send(invalid)).statusCode).toBe(400);
  expect(steeringRequestSchema.safeParse(body).success).toBe(false);
  expect(store.listSteering(id, true)).toHaveLength(0);
  const [original] = store.listSteering(id);
  expect(original?.consumedAt).toEqual(expect.any(Number));
  const resend = await send(batch({ requestId: randomUUID() }));
  expect(resend.statusCode).toBe(200);
  expect(resend.json().id).not.toBe(original?.id);
  for (let i = 0; i < 2; i++)
    expect((await send({ sourceClient: "WEB", content })).statusCode).toBe(200);
  expect(store.listSteering(id, true)).toHaveLength(3);
  expect(
    store.listEvents(id).filter((e) => e.eventType === "USER_STEERED" && !e.payload.reviewBatch),
  ).toHaveLength(2);
  await engine.completeSession(id);
  await app.close();
  app = createApp(fixture.settings, new FakePlanningModel());
  const retry = await send(body);
  expect(retry.statusCode).toBe(200);
  expect(retry.json()).toEqual(original);
  expect((await send(batch({ requestId: randomUUID() }))).statusCode).toBe(409);
  expect(app.services.store.listSteering(id)).toHaveLength(4);
});

it("keeps the live monitor accessible when the root opens the fork", async () => {
  const linked = createApp(
    { ...fixture.settings, webUrl: "https://chat.example.test/" },
    new FakePlanningModel(),
  );
  try {
    expect((await linked.inject({ url: "/" })).headers.location).toBe("https://chat.example.test/");
    expect((await linked.inject({ url: "/monitor" })).statusCode).toBe(200);
  } finally {
    await linked.close();
  }
});

it("uses the same project transcript for Web and VS Code and deduplicates delivery", async () => {
  const session = await app.services.engine.createSession("demo");
  const path = `/v1/sessions/${session.id}`;
  const messageId = "68633a52-00a5-4ba7-ad04-9448432f05c2";
  const send = () =>
    app.inject({ method: "POST", url: `${path}/chat`, payload: { content: "/status", messageId } });
  expect((await send()).statusCode).toBe(200);
  expect((await send()).statusCode).toBe(200);
  const run = app.services.store.getOrchestratorRunId(session.id);
  app.services.store.appendEvent(
    session.id,
    run,
    "SESSION_CHAT",
    { role: "user", content: "From the IDE" },
    { sourceClient: "VSCODE" },
  );
  const history = (await app.inject({ url: `${path}/messages` })).json();
  expect(history.messages.map((m: { sourceClient: string }) => m.sourceClient)).toEqual([
    "WEB",
    "SYSTEM",
    "VSCODE",
  ]);
  expect(
    (await app.inject({ url: `${path}/messages?afterSeq=${history.messages[1].seq}` })).json()
      .messages,
  ).toHaveLength(1);
  expect(app.services.engine.listSessions().map((s) => s.id)).toEqual([session.id]);
});

it("requires device approval with a blank key and limits the resulting grant to web operations", async () => {
  const locked = createApp(
    { ...fixture.settings, apiToken: "fixture-access" },
    new FakePlanningModel(),
  );
  try {
    expect((await locked.inject({ url: "/v1/sessions" })).statusCode).toBe(401);
    const pair = (await locked.inject({ method: "POST", url: "/v1/web/pair" })).json();
    const redeem = () =>
      locked.inject({ method: "POST", url: "/v1/web/redeem", payload: { proof: pair.proof } });
    expect((await redeem()).statusCode).toBe(202);
    WebAccess.approve(locked.services.store.database, pair.code);
    const { token } = (await redeem()).json();
    expect((await redeem()).statusCode).toBe(410);
    const headers = { authorization: `Bearer ${token}` };
    expect((await locked.inject({ url: "/v1/sessions", headers })).statusCode).toBe(200);
    expect((await locked.inject({ url: "/v1/ws", headers })).statusCode).toBe(401);
  } finally {
    await locked.close();
  }
});

it("pushes changes to both open clients and completes approved work with both disconnected", async () => {
  await app.close();
  app = createApp(
    { ...fixture.settings, continuousEnabled: true, continuousIntervalMs: 100 },
    new FakePlanningModel(),
    new FakeAgentModel(),
  );
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const session = await app.services.engine.createSession("demo");
  const socket = new WebSocket(`${address.replace(/^http/, "ws")}/v1/ws`);
  const client = new ScrapyardRpcClient(address, () => socket as unknown as RpcSocket);
  const abort = new AbortController();
  try {
    await client.connect();
    await client.call("session.attach", { sessionId: session.id });
    const feed = await fetch(`${address}/v1/workspace/updates?sessionId=${session.id}`, {
      signal: abort.signal,
    });
    expect(feed.headers.get("content-type")).toContain("text/event-stream");
    if (!feed.body) throw new Error("Missing workspace update stream");
    const reader = feed.body.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toContain('"catalog":true');
    const notices: unknown[] = [];
    client.onEvent((event) => notices.push(event));
    await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/chat`,
      payload: { content: "/status" },
    });
    await vi.waitFor(() =>
      expect(notices).toContainEqual(
        expect.objectContaining({
          payload: expect.objectContaining({
            event: expect.objectContaining({ sourceClient: "WEB", eventType: "SESSION_CHAT" }),
          }),
        }),
      ),
    );
    expect((await reader.read()).value).toContain('"project":true');
    await client.call("session.chat", { sessionId: session.id, content: "/plan Update hello.txt" });
    expect((await reader.read()).value).toContain('"project":true');
    const history = (await app.inject({ url: `/v1/sessions/${session.id}/messages` })).json();
    expect(history.messages.at(-2).sourceClient).toBe("VSCODE");
    const planSeq = app.services.store.currentPlanSeq(session.id);
    for (const [method, extra] of [
      ["approval.resolve", { approved: true }],
      ["session.set_mode", { mode: "ACT" }],
    ] as const) {
      await expect(
        client.call(method, { sessionId: session.id, ...extra, planSeq: planSeq + 1 }),
      ).rejects.toThrow();
      await expect(client.call(method, { sessionId: session.id, ...extra })).rejects.toThrow();
      expect(app.services.engine.getSession(session.id).status).toBe("WAITING_APPROVAL");
    }
    await client.call("approval.resolve", {
      sessionId: session.id,
      approved: true,
      planSeq: app.services.store.currentPlanSeq(session.id),
    });
    const disconnected = once(socket, "close");
    client.close();
    abort.abort();
    await disconnected;
    await vi.waitFor(
      () => expect(app.services.store.listTasks(session.id)[0]?.status).toBe("DONE"),
      {
        timeout: 10_000,
      },
    );
    expect(await readFile(path.join(session.worktreePath, "hello.txt"), "utf8")).toContain(
      "scrapyard",
    );
    expect(app.services.store.listCheckpoints(session.id).length).toBeGreaterThan(1);
  } finally {
    abort.abort();
    client.close();
  }
}, 15_000);

it("promotes an ordinary chat into the same isolated project and keeps its planning context", async () => {
  const model = new FakePlanningModel();
  const planned = vi.spyOn(model, "generatePlan");
  await app.close();
  app = createApp(fixture.settings, model);
  const created = await app.inject({ method: "POST", url: "/v1/sessions", payload: {} });
  expect(created.statusCode).toBeLessThan(300);
  const chat = created.json();
  const url = "/v1/sessions/" + chat.id;
  expect(chat.executionMode).toBe("CHAT_ONLY");
  expect(chat.worktreePath).toBe("");
  expect(app.services.engine.listSessions()).toHaveLength(0);
  expect(() => app.services.store.getSession(chat.id)).toThrow(/repository/i);
  const fetchModel = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      choices: [
        {
          message: {
            content:
              "Let us use Celsius.\n\n---\nNo files changed.\n[Workspace](/agent/sessions/0123456789abcdef0123456789abcdef) · [Download zip](/agent/sessions/0123456789abcdef0123456789abcdef/archive.zip)",
          },
        },
      ],
    }),
  );
  try {
    const reply = await app.inject({
      method: "POST",
      url: url + "/chat",
      payload: { content: "Use a Celsius scale" },
    });
    expect(reply.statusCode).toBe(200);
    expect(JSON.parse(String(fetchModel.mock.calls[0]?.[1]?.body)).messages.at(-1)).toEqual({
      role: "user",
      content: "Use a Celsius scale",
    });
  } finally {
    fetchModel.mockRestore();
  }
  const bind = (repoId: string) =>
    app.inject({ method: "POST", url: url + "/repository", payload: { repoId } });
  expect((await bind("missing-repository")).statusCode).toBeGreaterThanOrEqual(400);
  expect(app.services.store.getConversation(chat.id).executionMode).toBe("CHAT_ONLY");
  const bindings = await Promise.all([bind("demo"), bind("demo")]);
  expect(bindings.map((r) => r.statusCode)).toEqual([200, 200]);
  expect(bindings[0]?.json()).toMatchObject({
    id: chat.id,
    repoId: "demo",
    executionMode: "REMOTE_REPO",
  });
  expect((await bind("other")).statusCode).toBe(409);
  expect(
    app.services.store
      .listEvents(chat.id)
      .filter((e) => e.eventType === "SESSION_REPOSITORY_ATTACHED"),
  ).toHaveLength(1);
  expect(
    app.services.store.sessionMessages(chat.id).messages.map((e) => e.payload.content),
  ).toEqual(["Use a Celsius scale", "Let us use Celsius."]);
  await app.services.engine.generatePlan(chat.id, "Implement the converter");
  expect(planned.mock.calls[0]?.[1]).toContain("Use a Celsius scale");
  expect((await app.inject({ url: "/v1/sessions" })).json()).toEqual([
    expect.objectContaining({ id: chat.id, title: "Use a Celsius scale" }),
  ]);
});

it("[web.pairing] remembers a paired device across Harness restarts, limits its scope, and forgets only that device", async () => {
  const peer = await app.services.engine.createSession("demo");
  const device = "/v1/web/device";
  const enroll = async () => {
    const pending = (await app.inject({ method: "POST", url: "/v1/web/pair" })).json();
    WebAccess.approve(app.services.store.database, pending.code);
    const redeemed = await app.inject({
      method: "POST",
      url: "/v1/web/redeem",
      payload: { proof: pending.proof },
    });
    const { token } = redeemed.json();
    expect(token).toMatch(/^sydw_/);
    expect(redeemed.json().expiresAt).toBeGreaterThan(Date.now() + 300 * 86_400_000);
    return { authorization: "Bearer " + token };
  };
  const first = await enroll(),
    second = await enroll();
  const check = (headers: Record<string, string>) => app.inject({ url: device, headers });
  expect((await app.inject({ method: "POST", url: device })).statusCode).toBe(401);
  await app.close();
  app = createApp(fixture.settings, new FakePlanningModel());
  expect((await check(first)).statusCode).toBe(200);
  expect((await app.inject({ url: "/v1/sessions/" + peer.id, headers: first })).statusCode).toBe(
    200,
  );
  expect((await app.inject({ url: "/v1/ws", headers: first })).statusCode).toBe(401);
  expect((await app.inject({ method: "POST", url: device, headers: first })).statusCode).toBe(401);
  expect((await app.inject({ method: "DELETE", url: device, headers: first })).statusCode).toBe(
    204,
  );
  expect((await check(first)).statusCode).toBe(401);
  expect((await app.inject({ url: "/v1/sessions", headers: first })).statusCode).toBe(401);
  expect((await check(second)).statusCode).toBe(200);
  const oldExpiry = (await check(second)).json().expiresAt;
  const clock = vi.spyOn(Date, "now");
  try {
    clock.mockReturnValue(oldExpiry - 1000);
    expect((await check(second)).json().expiresAt).toBeGreaterThan(oldExpiry);
    clock.mockReturnValue(oldExpiry + 366 * 86_400_000);
    expect((await check(second)).statusCode).toBe(401);
  } finally {
    clock.mockRestore();
  }
});

it("exchanges a configured server key for a web-scoped device", async () => {
  await app.close();
  app = createApp({ ...fixture.settings, apiToken: "test-server-access" }, new FakePlanningModel());
  const exchange = (authorization: string) =>
    app.inject({ method: "POST", url: "/v1/web/device", headers: { authorization } });
  expect((await exchange("Bearer invalid")).statusCode).toBe(401);
  const grant = (await exchange("Bearer test-server-access")).json();
  expect(grant.token).toMatch(/^sydw_/);
  expect((await exchange("Bearer " + grant.token)).statusCode).toBe(401);
  expect(
    (await app.inject({ url: "/v1/sessions", headers: { authorization: "Bearer " + grant.token } }))
      .statusCode,
  ).toBe(200);
});

it("pushes shared conversation-list changes before a VS Code window opens any chat", async () => {
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  // The catalog connection shares the same authenticated WebSocket as chat.
  const catalog = new ScrapyardRpcClient(
    address.replace(/^http/, "ws") + "/v1/ws",
    (url) => new WebSocket(url) as unknown as RpcSocket,
  );
  try {
    await catalog.connect();
    const notices: unknown[] = [];
    catalog.onEvent((e) => notices.push(e));
    expect(await catalog.call("session.catalog", {})).toEqual([]);
    const session = (await app.inject({ method: "POST", url: "/v1/sessions", payload: {} })).json();
    await vi.waitFor(() =>
      expect(notices).toContainEqual({ event: "session.catalog.changed", payload: {} }),
    );
    notices.length = 0;
    expect(await catalog.call("session.catalog", {})).toEqual([
      expect.objectContaining({ id: session.id, title: "新對話", repoId: "" }),
    ]);
    await app.inject({
      method: "POST",
      url: "/v1/sessions/" + session.id + "/repository",
      payload: { repoId: "demo" },
    });
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    expect(await catalog.call("session.catalog", {})).toEqual([
      expect.objectContaining({ id: session.id, repoId: "demo" }),
    ]);
    expect((await app.inject({ url: "/v1/sessions/" + session.id + "/nodes" })).json()).toEqual([]);
  } finally {
    catalog.close();
  }
});

it("[approvals.count] counts pending approvals for unopened sessions and clears the indicator on cancellation", async () => {
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const catalog = new ScrapyardRpcClient(
    address,
    () => new WebSocket(`${address.replace(/^http/, "ws")}/v1/ws`) as unknown as RpcSocket,
  );
  const session = await app.services.engine.createSession("demo");
  const other = await app.services.engine.createSession("demo");
  const { approvals, store } = app.services;
  const controller = new AbortController();
  const request = () =>
    approvals.requestApproval(session.id, store.getOrchestratorRunId(session.id), {
      tool: "terminal.exec",
      summary: "private command details",
      signal: controller.signal,
    });
  try {
    await catalog.connect();
    await catalog.call("session.catalog", {});
    const notices: unknown[] = [];
    catalog.onEvent((event) => notices.push(event));
    const decision = request();
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    const rows = await catalog.call("session.catalog", {});
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: session.id, pendingToolApprovals: 1, status: "RUNNING" }),
        expect.objectContaining({ id: other.id, pendingToolApprovals: 0 }),
      ]),
    );
    expect(JSON.stringify(rows)).not.toContain("private command details");
    const web = async () => (await app.inject({ url: "/v1/sessions?approvals=counts" })).json();
    expect(await web()).toContainEqual(
      expect.objectContaining({ id: session.id, pendingToolApprovals: 1 }),
    );
    expect(JSON.stringify(await web())).not.toContain("private command details");
    expect((await app.inject({ url: "/v1/sessions" })).json()[0]).not.toHaveProperty(
      "pendingToolApprovals",
    );
    controller.abort();
    await expect(decision).rejects.toThrow("cancelled");
    expect(await web()).toContainEqual(
      expect.objectContaining({ id: session.id, pendingToolApprovals: 0 }),
    );
    await vi.waitFor(() => expect(notices).toHaveLength(2));
    expect(await catalog.call("session.catalog", {})).toContainEqual(
      expect.objectContaining({ id: session.id, pendingToolApprovals: 0 }),
    );
    await expect(request()).rejects.toThrow("cancelled");
    expect(approvals.list(session.id)).toHaveLength(1);
    expect(store.listEvents(session.id).at(-1)).toMatchObject({
      eventType: "APPROVAL_RESOLVED",
      payload: { approved: false },
    });
  } finally {
    controller.abort();
    catalog.close();
  }
});

it("keeps diagnostic bursts out of both transcripts and only returns bounded metadata to an open diagnostics drawer", async () => {
  const s = await app.services.engine.createSession("demo");
  const store = app.services.store,
    run = store.getOrchestratorRunId(s.id);
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const client = new ScrapyardRpcClient(
    address.replace(/^http/, "ws") + "/v1/ws",
    (url) => new WebSocket(url) as unknown as RpcSocket,
  );
  const abort = new AbortController();
  try {
    await client.connect();
    const snapshot = await client.call("session.attach", { sessionId: s.id, view: "conversation" });
    expect(snapshot).not.toHaveProperty("recentDeltas");
    expect(snapshot).not.toHaveProperty("events");
    const notices: unknown[] = [];
    client.onEvent((event) => notices.push(event));
    const feed = async (uri: string) => {
      const response = await fetch(address + uri, { signal: abort.signal });
      if (!response.body) throw new Error("Missing SSE body");
      return response.body.pipeThrough(new TextDecoderStream()).getReader();
    };
    const main = await feed("/v1/workspace/updates?sessionId=" + s.id);
    await main.read();
    const diag = await feed("/v1/sessions/" + s.id + "/diagnostics");
    await diag.read();
    for (let i = 0; i < 90; i++)
      store.appendEvent(s.id, run, "LEASE_RENEWED", { privateText: "fixture-private" });
    app.services.deltaBus.publish({
      sessionId: s.id,
      agentRunId: run,
      kind: "terminal.delta",
      stream: "stderr",
      chunk: "fixture-private",
      timestamp: Date.now(),
    });
    const diagnostics = (await diag.read()).value ?? "";
    expect(diagnostics).toContain('"bytes":15');
    expect(diagnostics).not.toContain("fixture-private");
    expect(store.diagnosticEvents(s.id)).toHaveLength(60);
    expect(store.sessionMessages(s.id).messages).toEqual([]);
    await vi.waitFor(() => expect(notices.length).toBeGreaterThan(0));
    expect(JSON.stringify(notices)).not.toMatch(/fixture-private|stream\.delta|taskRoute/);
    const pending = main.read();
    const idle = await Promise.race([
      pending.then(() => "unexpected"),
      new Promise((resolve) => setTimeout(() => resolve("quiet"), 70)),
    ]);
    expect(idle).toBe("quiet");
    await app.inject({
      method: "POST",
      url: "/v1/sessions/" + s.id + "/chat",
      payload: { content: "/status" },
    });
    expect((await pending).value).toContain('"messages":true');
    expect(store.sessionMessages(s.id).messages).toHaveLength(2);
  } finally {
    abort.abort();
    client.close();
  }
});

it("[checkpoint.access] reads identical immutable text in the native diff and Web checkpoint, and keeps device operations session-scoped", async () => {
  const a = await app.services.engine.createSession("demo"),
    b = await app.services.engine.createSession("demo");
  await app.services.engine.submitPlan(a.id, createPlan());
  await app.services.engine.resolveApproval(
    a.id,
    true,
    app.services.engine.store.currentPlanSeq(a.id),
  );
  await app.services.engine.applyPatch(a.id, helloPatch());
  const cp = app.services.store.listCheckpoints(a.id).at(-1);
  if (!cp) throw new Error("Expected a checkpoint for the test patch");
  const addr = await app.listen({ host: "127.0.0.1", port: 0 });
  const client = new ScrapyardRpcClient(
    addr.replace(/^http/, "ws") + "/v1/ws",
    (url) => new WebSocket(url) as unknown as RpcSocket,
  );
  const token = new WebAccess(app.services.store.database).issueDevice().token;
  const headers = { authorization: "Bearer " + token },
    path = "/v1/sessions/" + a.id;
  try {
    await client.connect();
    await expect(client.call("session.review", { sessionId: a.id, sha: cp.sha })).rejects.toThrow();
    await client.call("session.attach", { sessionId: a.id, view: "conversation" });
    expect(await client.call("session.review", { sessionId: a.id, sha: cp.sha })).toEqual({
      files: ["hello.txt"],
    });
    expect(
      await client.call("session.review", { sessionId: a.id, sha: cp.sha, file: "hello.txt" }),
    ).toEqual({ before: "hello\n", after: "hello\nscrapyard\n" });
    await expect(
      client.call("session.review", { sessionId: a.id, sha: cp.sha, file: ".env" }),
    ).rejects.toThrow();
    await client.call("session.attach", { sessionId: b.id, view: "conversation" });
    await expect(
      client.call("session.review", { sessionId: b.id, sha: cp.sha, file: "hello.txt" }),
    ).rejects.toThrow();
    expect((await app.inject({ url: path + "/workbench", headers })).json()).toMatchObject({
      nodes: 0,
      queue: [],
      approvals: [],
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: path + "/queue",
          headers,
          payload: { content: "follow up", sourceClient: "WEB" },
        })
      ).statusCode,
    ).toBe(201);
    expect((await app.inject({ url: path + "/workbench", headers })).json().queue[0].content).toBe(
      "follow up",
    );
    expect((await app.inject({ method: "DELETE", url: path + "/queue", headers })).statusCode).toBe(
      200,
    );
    expect((await app.inject({ url: path + "/events", headers })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "DELETE", url: path + "/worktree", headers })).statusCode,
    ).toBe(401);
  } finally {
    client.close();
  }
});

it("keeps automatic steering receipts and model preambles out of history without altering original events or code examples", async () => {
  const s = await app.services.engine.createSession("demo");
  await app.services.engine.submitPlan(s.id, createPlan());
  const url = "/v1/sessions/" + s.id,
    messageId = crypto.randomUUID();
  const send = () =>
    app.inject({
      method: "POST",
      url: url + "/chat",
      payload: { content: "補上邊界測試", messageId },
    });
  await send();
  await send();
  const store = app.services.store,
    run = store.getOrchestratorRunId(s.id);
  const receipt = store.findChatTurn(s.id, messageId).find((e) => e.payload.role === "assistant");
  if (!receipt) throw new Error("Expected a durable steering receipt");
  expect(receipt.payload.presentation).toBe("activity");
  store.appendEvent(s.id, run, "SESSION_CHAT", {
    role: "assistant",
    content: receipt.payload.content,
  });
  store.appendEvent(s.id, run, "SESSION_CHAT", {
    role: "assistant",
    content: "<think>fixture-only</think>\n結果如下\n```html\n<think>literal</think>\n```",
  });
  store.appendEvent(s.id, run, "SESSION_CHAT", { role: "user", content: receipt.payload.content });
  const visible = store.sessionMessages(s.id).messages;
  expect(visible.map((e) => e.payload.content)).toEqual([
    "補上邊界測試",
    "結果如下\n```html\n<think>literal</think>\n```",
    receipt.payload.content,
  ]);
  expect(store.listEvents(s.id).filter((e) => e.eventType === "SESSION_CHAT")).toHaveLength(5);
});
