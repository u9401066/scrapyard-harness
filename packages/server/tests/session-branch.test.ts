// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import {
  type BranchSessionRequest,
  sessionBranchSchema,
  workspaceSessionSchema,
} from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { steeringReceipt } from "../src/store/event-store.js";
import { createPlan, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
let headers: { authorization: string };
const make = () => createApp(fixture.settings, new FakePlanningModel());
const url = (id: string) => "/v1/sessions/" + id + "/branch";
const post = (id: string, payload: object) =>
  app.inject({ method: "POST", url: url(id), payload, headers });
const request = (sourceSeq: number, action: BranchSessionRequest["action"] = "branch") => ({
  sourceSeq,
  action,
  requestId: randomUUID(),
});
function record(id: string, role: string, content: string, fields = {}) {
  const { store } = app.services;
  return store.appendEvent(id, store.getOrchestratorRunId(id), "SESSION_CHAT", {
    role,
    content,
    ...fields,
  }).seq;
}
function copied(id: string) {
  return app.services.store.sessionMessages(id).messages.map((event) => event.payload.content);
}

beforeEach(async () => {
  fixture = await fixtureWorkspace();
  fixture.settings.apiToken = "local-fixture";
  app = make();
  headers = {
    authorization: "Bearer " + new WebAccess(app.services.store.database).issueDevice().token,
  };
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  await fixture.cleanup();
});

it("[branches.create] branches only visible history, edits or regenerates from the correct question and never executes the copied text", async () => {
  const { engine, store, integrations, backend } = app.services;
  const { id } = await engine.createSession("demo");
  await engine.submitPlan(id, createPlan());
  const before = store.listEvents(id).length;
  expect(
    (
      await app.inject({
        url: "/v1/sessions/" + id + "/chat",
        method: "POST",
        headers,
        payload: { content: "/approve", chatOnly: true, messageId: randomUUID() },
      })
    ).statusCode,
  ).toBe(409);
  expect(store.listEvents(id)).toHaveLength(before);
  integrations.set(id, "plugin", "scrapyard-code-search", false);
  store.organizeConversation(id, { action: "archive" }, "WEB");
  const first = randomUUID();
  record(id, "user", "First question", { messageId: first, internal: "sensitive-extra" });
  record(id, "assistant", "<think>private</think>First reply", { messageId: first });
  record(id, "assistant", "Internal detail", { presentation: "activity" });
  record(id, "assistant", steeringReceipt(id));
  record(id, "assistant", "Failed detail", { failed: true });
  record(id, "tool", "Tool body");
  const messageId = randomUUID();
  const question = record(id, "user", "/act keep as draft", { messageId });
  const answer = record(id, "assistant", "Second reply", { messageId });
  const retryId = randomUUID();
  record(id, "user", "Try again", { messageId: retryId });
  record(id, "user", "Other concurrent question", { messageId: randomUUID() });
  const failure = record(id, "assistant", "Diagnostic", { messageId: retryId, failed: true });
  const initial = store.listEvents(id);
  const worktree = vi.spyOn(backend, "createSessionWorktree");
  const network = vi.spyOn(globalThis, "fetch");
  const payload = request(answer);
  const response = await post(id, payload);
  expect(response.statusCode).toBe(200);
  expect(response.headers["cache-control"]).toContain("no-store");
  const result = sessionBranchSchema.parse(response.json());
  const child = result.sessionId;
  expect(result).toEqual({
    sessionId: child,
    sourceSessionId: id,
    sourceSeq: answer,
    action: "branch",
    draft: "",
  });
  expect(child).not.toBe(id);
  const origin = { sessionId: id, sourceSeq: answer };
  expect(store.getConversation(child)).toMatchObject({
    branchFrom: origin,
    workflowMode: "PLAN",
    executionMode: "CHAT_ONLY",
    repoId: "",
    repoPath: "",
    worktreePath: "",
    plan: null,
    externalChatId: null,
  });
  expect(store.getConversation(child).archived).toBeUndefined();
  expect(integrations.state(child).tools.size).toBe(0);
  const expected = ["First question", "First reply", "/act keep as draft", "Second reply"];
  expect(copied(child)).toEqual(expected);
  const events = store.listEvents(child);
  expect(events.map((e) => e.eventType)).toEqual([
    "SESSION_CREATED",
    ...expected.map(() => "SESSION_CHAT"),
  ]);
  for (const value of [
    first,
    messageId,
    "sensitive-extra",
    "private",
    "Internal detail",
    "Tool body",
    "Diagnostic",
    "Failed detail",
  ])
    expect(JSON.stringify(events)).not.toContain(value);
  for (const [seq, action] of [
    [question, "edit"],
    [answer, "regenerate"],
  ] as const) {
    const edit = sessionBranchSchema.parse((await post(id, request(seq, action))).json());
    expect(edit.draft).toBe("/act keep as draft");
    expect(copied(edit.sessionId)).toEqual(expected.slice(0, 2));
  }
  const retry = sessionBranchSchema.parse((await post(id, request(failure, "regenerate"))).json());
  expect(retry.draft).toBe("Try again");
  expect(copied(retry.sessionId)).toEqual(expected);
  const childAnswer = events.at(-1)!.seq;
  const grandchild = sessionBranchSchema.parse(
    (await post(child, request(childAnswer, "regenerate"))).json(),
  );
  expect(grandchild.draft).toBe("/act keep as draft");
  expect(store.getConversation(grandchild.sessionId).branchFrom).toEqual({
    sessionId: child,
    sourceSeq: childAnswer,
  });
  expect(store.listEvents(id)).toEqual(initial);
  expect(worktree).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
  const count = store.listConversations().length;
  await app.close();
  app = make();
  expect((await post(id, payload)).json()).toEqual(result);
  expect(app.services.store.listConversations()).toHaveLength(count);
  const sessions = workspaceSessionSchema
    .array()
    .parse((await app.inject({ url: "/v1/sessions", headers })).json());
  expect(sessions.find((s) => s.id === child)?.branchFrom).toEqual(origin);
  expect((await app.inject({ url: "/v1/sessions/" + child, headers })).json().branchFrom).toEqual(
    origin,
  );
  expect(copied(child)).toEqual(expected);
});

it("[branches.access] rejects forged, hidden or cross-session anchors, bounds context and handles concurrent retries atomically", async () => {
  const { engine, store } = app.services;
  const { id } = await engine.createSession();
  const other = await engine.createSession();
  const user = record(id, "user", "First");
  const invalid = [
    request(store.listEvents(id)[0]!.seq),
    request(record(other.id, "user", "Elsewhere")),
    request(record(id, "assistant", "Internal", { presentation: "activity" })),
    request(record(id, "assistant", steeringReceipt(id))),
    request(record(id, "assistant", "Failure", { failed: true })),
    request(record(id, "tool", "tool output")),
    request(record(id, "assistant", "No matching turn", { messageId: randomUUID() }), "regenerate"),
    request(record(id, "assistant", "Missing id"), "regenerate"),
    request(record(id, "assistant", "Answer"), "edit"),
    request(user, "regenerate"),
  ];
  const input = request(user);
  for (const extra of [
    { sourceSeq: 0 },
    { sourceSeq: 1.2 },
    { sourceSeq: Number.MAX_SAFE_INTEGER },
    { action: "run" },
    { requestId: undefined },
    { requestId: "invalid" },
    { draft: "injected" },
    { worktreePath: "forged" },
    { repoId: "demo" },
    { sourceSessionId: other.id },
  ])
    expect((await post(id, { ...input, ...extra })).statusCode).toBe(400);
  expect((await app.inject({ method: "POST", url: url(id), payload: input })).statusCode).toBe(401);
  expect((await post(randomUUID(), input)).statusCode).toBe(404);
  for (const payload of invalid) expect((await post(id, payload)).statusCode).toBe(409);
  expect(store.listConversations()).toHaveLength(2);
  // A failed transcript insert cannot commit a ghost conversation or reserve
  // the request ID. A subsequent retry must create the complete branch once.
  const emitted = vi.fn();
  const unsubscribe = store.subscribe("*", emitted);
  store.database.exec(`CREATE TEMP TRIGGER simulate_copy_failure BEFORE INSERT ON events
    WHEN NEW.event_type='SESSION_CHAT' BEGIN SELECT RAISE(ABORT, 'synthetic-copy-failure'); END`);
  try {
    expect(() => store.branchSession(id, input)).toThrow("synthetic-copy-failure");
    expect(store.listConversations()).toHaveLength(2);
    expect(emitted).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
    store.database.exec("DROP TRIGGER simulate_copy_failure");
  }
  const replies = await Promise.all([post(id, input), post(id, input)]);
  expect(replies.map((res) => res.statusCode)).toEqual([200, 200]);
  expect(replies[0].json()).toEqual(replies[1].json());
  expect(copied(replies[0].json().sessionId)).toEqual(["First"]);
  expect((await post(id, { ...input, action: "edit" })).statusCode).toBe(409);
  expect(store.listConversations()).toHaveLength(3);

  for (let n = 0; n < 55; n++) record(id, "user", "turn-" + n);
  const anchor = record(id, "assistant", "Last answer");
  const bounded = sessionBranchSchema.parse((await post(id, request(anchor))).json());
  expect(copied(bounded.sessionId)).toHaveLength(50);
  expect(copied(bounded.sessionId)[0]).toBe("turn-6");
  expect(store.listEvents(bounded.sessionId)).toHaveLength(51);
  const large = record(id, "assistant", "x".repeat(63_999) + "🐱");
  const clipped = sessionBranchSchema.parse((await post(id, request(large))).json());
  expect(copied(clipped.sessionId).join("").length).toBeLessThanOrEqual(64_000);
  expect(copied(clipped.sessionId)).toEqual(["x".repeat(63_999)]);

  const access = new WebAccess(store.database);
  access.forget(headers.authorization.slice(7));
  expect((await post(id, request(user))).statusCode).toBe(401);
});
