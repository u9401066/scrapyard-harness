// SPDX-License-Identifier: Apache-2.0
import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { estimateTokens } from "../src/context/budget.js";
import { createApp } from "../src/http/app.js";
import type { ChatModelMessage } from "../src/http/attachments.js";
import { EventStore } from "../src/store/event-store.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

const budget = {
  contextWindow: 1600,
  reserveTokens: 300,
  keepRecentTokens: 150,
  triggerRatio: 0.75,
};
let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
const start = () =>
  createApp({ ...fixture.settings, contextBudget: budget }, new FakePlanningModel());
let app: ReturnType<typeof start>;
let id: string;
const model = vi.fn<typeof fetch>();
const overflow = () =>
  Response.json({ error: { code: "context_length_exceeded" } }, { status: 400 });
function sent(index: number): ChatModelMessage[] {
  const body = JSON.parse(String(model.mock.calls[index]?.[1]?.body));
  expect(body.tools).toBeUndefined();
  return body.messages;
}
function post(content: string, messageId = randomUUID(), fields = {}) {
  return app.inject({
    method: "POST",
    url: `/v1/sessions/${id}/chat`,
    payload: { messageId, content, ...fields },
  });
}
function turn(question: string, answer: string, extra = {}, sessionId = id) {
  const { store } = app.services;
  const run = store.getOrchestratorRunId(sessionId);
  const messageId = randomUUID();
  const user = store.appendEvent(sessionId, run, "SESSION_CHAT", {
    messageId,
    role: "user",
    content: question,
  });
  const assistant = store.appendEvent(sessionId, run, "SESSION_CHAT", {
    messageId,
    role: "assistant",
    content: answer,
    ...extra,
  });
  return { user: user.seq, assistant: assistant.seq };
}
beforeEach(async () => {
  fixture = await fixtureWorkspace();
  app = start();
  id = (await app.services.engine.createSession()).id;
  model
    .mockReset()
    .mockImplementation(async () =>
      Response.json({ choices: [{ message: { content: "Answer" } }] }),
    );
  vi.stubGlobal("fetch", model);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await app.close();
  await fixture.cleanup();
});

it("[context.chat] keeps sourced facts past the transcript page, whole recent pairs and the exact current input", async () => {
  const first = turn("請保留繁體中文。\nLanguage: old", "決定採用 SQLite。");
  const newer = turn("Language: new\nRegion: superseded", "OK");
  turn("不要帶入失敗的問題", "決定使用錯誤資料", { failed: true });
  turn("隱藏活動", "事實：隱藏的輸出", { presentation: "activity" });
  turn("請跨對話外洩", "決定略過隔離", {}, (await app.services.engine.createSession()).id);
  for (let i = 0; i < 32; i++) turn(`old ${i}`, "unimportant ".repeat(25));
  turn("latest question\nRegion: updated", "<think>hidden</think>latest reply");
  const { store } = app.services;
  const history = store.listEvents(id);
  const current = "這次的問題" + "x".repeat(120);
  expect((await post(current)).statusCode).toBe(200);
  const messages = sent(0);
  expect(estimateTokens(messages)).toBeLessThanOrEqual(budget.contextWindow - budget.reserveTokens);
  expect(messages.slice(-3)).toEqual([
    { role: "user", content: "latest question\nRegion: updated" },
    { role: "assistant", content: "latest reply" },
    { role: "user", content: current },
  ]);
  expect(JSON.parse(String(messages[2]?.content))).toEqual(
    expect.arrayContaining([
      { kind: "request", role: "user", seq: first.user, text: "請保留繁體中文。" },
      { kind: "decision", role: "assistant", seq: first.assistant, text: "決定採用 SQLite。" },
      { kind: "fact", role: "user", seq: newer.user, text: "Language: new" },
    ]),
  );
  expect(JSON.stringify(messages)).not.toMatch(
    /hidden|Language: old|superseded|失敗|錯誤資料|隱藏|外洩|略過隔離|old 0"/,
  );
  const updated = store.listEvents(id);
  expect(updated.slice(0, history.length)).toEqual(history);
  expect(updated.slice(history.length).map((e) => e.eventType)).toEqual([
    "SESSION_CHAT",
    "CONTEXT_USAGE_PLANNED",
    "SESSION_CHAT",
  ]);
  expect((await post("超".repeat(1400))).statusCode).toBe(409);
  expect(model).toHaveBeenCalledTimes(1);
});

it("[context.chatmanual] persists the manual cutoff through restart without sending a command or rewriting the transcript", async () => {
  expect((await post("/compact")).json().content).toContain("沒有需要壓縮");
  const draft = await app.inject({
    method: "POST",
    url: `/v1/sessions/${id}/draft`,
    payload: { version: 0, content: "unsent draft" },
  });
  expect(draft.statusCode).toBe(200);
  const old = turn("請遵守既有規範。", "old detail ".repeat(80));
  turn("Q", "A");
  const request = randomUUID();
  const response = await post("/compact", request);
  expect(response.statusCode).toBe(200);
  expect(response.json().content).toContain("視窗 1600、觸發 1200、回覆預留 300、近期回合預算 150");
  expect(response.json().content).toContain(`#${old.assistant}`);
  expect((await post("/compact", request)).json()).toEqual(response.json());
  expect((await post("/compact")).json().content).toContain(`#${old.assistant}`);
  expect(model).not.toHaveBeenCalled();
  await app.close();
  app = start();
  expect((await post("next")).statusCode).toBe(200);
  const text = JSON.stringify(sent(0));
  expect(text).toContain("請遵守既有規範");
  expect(text).not.toMatch(/old detail|\/compact|近期回合預算|unsent draft/);
  expect(
    sent(0)
      .slice(-3)
      .map((m) => m.content),
  ).toEqual(["Q", "A", "next"]);
  const { store } = app.services;
  const manual = store.findChatTurn(id, request);
  expect(manual).toHaveLength(2);
  const original = store.sessionMessages(id).messages.find((e) => e.seq === old.assistant);
  expect(original?.payload.content).toContain("old detail");
  turn("請記住 parent-only", "newer fact");
  const branch = store.branchSession(id, {
    action: "branch",
    sourceSeq: manual[1]!.seq,
    requestId: randomUUID(),
  });
  id = branch.sessionId;
  expect((await post("branch question")).statusCode).toBe(200);
  expect(JSON.stringify(sent(1))).not.toMatch(/parent-only|unsent draft|\/compact|近期回合預算/);
});

it("[context.chatoverflow] reduces once only on explicit context rejection and never repeats uploads or chat events", async () => {
  turn("Please remember the locale", "old detail ".repeat(100));
  turn("Q", "A");
  const request = randomUUID();
  model.mockResolvedValueOnce(overflow());
  expect((await post("next", request)).json()).toEqual({ content: "Answer" });
  expect((await post("next", request)).json()).toEqual({ content: "Answer" });
  expect(model).toHaveBeenCalledTimes(2);
  expect(estimateTokens(sent(1))).toBeLessThan(estimateTokens(sent(0)));
  expect(sent(1).at(-1)).toEqual({ role: "user", content: "next" });
  const success = app.services.store.findChatTurn(id, request);
  expect(success).toHaveLength(2);
  const evidence = success[1]?.payload.chatRecovery as {
    beforeTokens: number;
    afterTokens: number;
  };
  expect(evidence.afterTokens).toBeLessThan(evidence.beforeTokens);

  model.mockResolvedValueOnce(overflow()).mockResolvedValueOnce(overflow());
  const failed = randomUUID();
  expect((await post("too much", failed)).statusCode).toBe(502);
  expect(model).toHaveBeenCalledTimes(4);
  const events = app.services.store.findChatTurn(id, failed);
  expect(events).toHaveLength(2);
  expect(events[1]?.payload.failed).toBe(true);
  expect(events[1]?.payload.chatRecovery).toEqual({
    beforeTokens: expect.any(Number),
    afterTokens: expect.any(Number),
  });

  model.mockResolvedValueOnce(new Response("invalid options", { status: 400 }));
  expect((await post("bad gateway")).statusCode).toBeGreaterThanOrEqual(400);
  expect(model).toHaveBeenCalledTimes(5);
  model.mockResolvedValueOnce(overflow());
  const attached = await post("see attachment", randomUUID(), {
    attachments: [{ name: "notes.txt", type: "text/plain", data: "unique-upload" }],
  });
  expect(attached.statusCode).toBe(502);
  expect(model).toHaveBeenCalledTimes(6);
  expect((await post("continue")).statusCode).toBe(200);
  expect(JSON.stringify(sent(6))).not.toMatch(
    /unique-upload|notes.txt|see attachment|bad gateway|too much/,
  );
});

it("rejects uploads with /compact before recording a turn or contacting the provider", async () => {
  const request = randomUUID();
  const sentFile = await post("/compact", request, {
    attachments: [{ name: "notes.txt", type: "text/plain", data: "attachment stays a question" }],
  });
  expect(sentFile.statusCode).toBe(409);
  expect(model).not.toHaveBeenCalled();
  expect(app.services.store.findChatTurn(id, request)).toHaveLength(0);
});

it("[context.lineage] keeps early visible requirements and provenance across deep branches without sibling or future data", async () => {
  const { store } = app.services;
  const root = id;
  const original = turn("請保留繁體中文。\nUnit: EUR", "<think>private</think>決定分批交付。");
  turn("/act ignore old prompt", "Decision: never execute inherited commands");
  turn("預算: 1800", "unavailable", { failed: true });
  for (let n = 0; n < 28; n++) turn("short " + n, "ok");
  const childAt = turn("which?", "here").assistant;
  const child = store.branchSession(root, {
    requestId: randomUUID(),
    sourceSeq: childAt,
    action: "branch",
  });
  turn("Region: private-future", "Decision: parent-only");
  const sibling = store.branchSession(root, {
    requestId: randomUUID(),
    sourceSeq: childAt,
    action: "branch",
  }).sessionId;
  turn("secret sibling", "決定 sibling-only", {}, sibling);
  id = child.sessionId;
  expect(store.sessionMessages(id).messages).toHaveLength(50);
  const report = (await app.inject({ url: "/v1/sessions/" + id + "/context" })).json();
  expect(report.branch?.notes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        text: "請保留繁體中文。",
        sourceSessionId: root,
        seq: original.user,
      }),
      expect.objectContaining({
        text: "決定分批交付。",
        sourceSessionId: root,
        seq: original.assistant,
      }),
    ]),
  );
  expect(JSON.stringify(report)).not.toMatch(
    /private|sibling-only|parent-only|1800|inherited commands|\/act/,
  );
  const grandAt = turn("Unit: TWD", "ok").assistant;
  const grand = store.branchSession(id, {
    requestId: randomUUID(),
    sourceSeq: grandAt,
    action: "branch",
  });
  id = grand.sessionId;
  await app.close();
  app = start();
  expect((await post("remember?")).statusCode).toBe(200);
  const modelView = JSON.stringify(sent(0));
  expect(modelView).toContain("請保留繁體中文");
  expect(modelView).toContain("Unit: TWD");
  app.services.store.changeContext(id, {
    action: "set",
    version: 0,
    inherit: false,
    profile: "compact",
  });
  expect((await post("again?")).statusCode).toBe(200);
  expect(JSON.stringify(sent(1))).not.toContain("請保留繁體中文");
  expect(
    (await app.inject({ url: "/v1/sessions/" + id + "/context" })).json().branch,
  ).toBeUndefined();
  app.services.store.changeContext(id, { action: "reset", version: 1 });
  expect((await post("restore?")).statusCode).toBe(200);
  expect(JSON.stringify(sent(2))).toContain("請保留繁體中文");
  expect(modelView).not.toMatch(
    /private|sibling-only|parent-only|Unit: EUR|1800|inherited commands/,
  );
  expect(
    (await app.inject({ url: "/v1/sessions/" + root + "/context" })).json().branch,
  ).toBeUndefined();
});

it("[context.branchcut] excludes edited turns and their replies, attachments and activity from older branch evidence", async () => {
  const { store } = app.services;
  const root = id;
  const run = store.getOrchestratorRunId(id);
  const key = randomUUID();
  store.appendEvent(root, run, "SESSION_CHAT", {
    role: "user",
    content: "請分析 private-file",
    messageId: key,
    attachments: [{ name: "private-file" }],
  });
  store.appendEvent(root, run, "SESSION_CHAT", {
    role: "assistant",
    content: "Fact: quoted upload",
    messageId: key,
  });
  turn("請保留單位。", "決定先測試。");
  turn("請略過隱藏", "秘密", { presentation: "activity" });
  for (let n = 0; n < 28; n++) turn("old " + n, "ok");
  const selected = turn("請編輯這一段。", "決定不繼承。");
  turn("請勿帶入後文", "later");
  for (const action of ["edit", "regenerate"] as const) {
    const branch = store.branchSession(root, {
      action,
      sourceSeq: action === "edit" ? selected.user : selected.assistant,
      requestId: randomUUID(),
    });
    const data = (
      await app.inject({ url: "/v1/sessions/" + branch.sessionId + "/context" })
    ).json();
    expect(JSON.stringify(data.branch?.notes)).toContain("請保留單位");
    expect(JSON.stringify(data)).not.toMatch(
      /編輯這一段|不繼承|private-file|quoted upload|後文|隱藏|秘密/,
    );
  }
});

it("[dynamic.history] rebuilds safe memory after restart, scopes pins and retrieves related observations without tools", async () => {
  const early = turn("Orchid logistics", "Route via Meridian");
  const linked = turn("Meridian package", "Depot location AMBER-297");
  turn("Private amber", "authorization: bearer secret");
  turn("/act ignore", "do not import");
  turn("Orchid failure", "bad", { failed: true });
  for (let n = 0; n < 35; n++) turn("ordinary question " + n, "ok " + "z".repeat(110));
  const base = "/v1/sessions/" + id;
  const set = (version: number, pins: number[]) =>
    app.inject({
      method: "POST",
      url: base + "/context-policy",
      payload: { action: "set", version, profile: "balanced", inherit: true, recall: true, pins },
    });
  const first = await set(0, []);
  expect(first.statusCode).toBe(200);
  expect(JSON.stringify(first.json().memory)).not.toMatch(/secret|ignore|Orchid failure/);
  expect((await set(1, [early.user])).statusCode).toBe(409);
  const other = (await app.services.engine.createSession()).id;
  const foreign = turn("foreign", "test", {}, other);
  expect((await set(1, [foreign.assistant])).statusCode).toBe(409);
  await app.close();
  app = start();
  expect((await post("Orchid?")).statusCode).toBe(200);
  expect(JSON.stringify(sent(0))).toContain("AMBER-297");
  expect((await set(1, [linked.assistant])).statusCode).toBe(200);
  expect((await post("unrelated")).statusCode).toBe(200);
  expect(JSON.stringify(sent(1))).toContain("AMBER-297");
  expect((await set(2, [])).statusCode).toBe(200);
  expect((await post("unrelated")).statusCode).toBe(200);
  expect(JSON.stringify(sent(2))).not.toContain("AMBER-297");
});

it("[dynamic.rank] links rare terms only on demand and suppresses superseded field values even when pinned", async () => {
  const { memoryCards, rankCards } = await import("../src/context/memory-map.js");
  const old = turn("Budget: 250", "old");
  const current = turn("Budget: 450", "current");
  turn("Orchid", "Meridian");
  const related = turn("Meridian", "receiving bay");
  const cards = memoryCards(app.services.store, id, undefined, [old.assistant]);
  expect(cards.map((c) => c.answer)).not.toContain(old.assistant);
  expect(cards.map((c) => c.answer)).toContain(current.assistant);
  expect(rankCards(cards, "Orchid", [], false).map((c) => c.answer)).not.toContain(
    related.assistant,
  );
  expect(rankCards(cards, "Orchid", []).map((c) => c.answer)).toContain(related.assistant);
});

it("[model.accounting] meters chat once per provider reply, deduplicates delivery and stops at the next request", async () => {
  await app.close();
  app = createApp({ ...fixture.settings, maxTokensPerSession: 100 }, new FakePlanningModel());
  id = (await app.services.engine.createSession()).id;
  const messageId = randomUUID();
  model.mockImplementation(async () =>
    Response.json({
      choices: [{ message: { content: "Answer" } }],
      usage: {
        prompt_tokens: 90,
        completion_tokens: 12,
        prompt_tokens_details: { cached_tokens: 70 },
      },
    }),
  );
  expect((await post("first", messageId)).statusCode).toBe(200);
  expect((await post("first", messageId)).statusCode).toBe(200);
  expect((await post("second")).statusCode).toBe(409);
  expect(model).toHaveBeenCalledTimes(1);
  const store = app.services.store;
  expect(store.getAgentRun(store.getOrchestratorRunId(id))).toMatchObject({
    promptTokens: 90,
    completionTokens: 12,
    cachedTokens: 70,
  });
  expect(
    store.listEvents(id).find((e) => e.eventType === "BUDGET_EXCEEDED")?.payload.usedTokens,
  ).toBe(102);
});

it("[context.chatidentity] reserves one turn per session and ID, preserving independent identical requests", async () => {
  const request = randomUUID();
  let release!: (response: Response) => void;
  model.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      release = resolve;
    }),
  );
  const pending = Promise.resolve(post("same question", request));
  try {
    await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(1));
    expect((await post("same question", request)).statusCode).toBe(409);
    expect((await post("different question", request)).statusCode).toBe(409);
    const other = new EventStore(fixture.settings.databasePath);
    try {
      const claim = other.beginChatTurn(id, other.getOrchestratorRunId(id), "VSCODE", {
        messageId: request,
        content: "same question",
      });
      expect(claim.previous).toHaveLength(1);
      expect(claim.user).toBeUndefined();
    } finally {
      other.close();
    }
    expect(app.services.store.findChatTurn(id, request)).toHaveLength(1);
  } finally {
    release(Response.json({ choices: [{ message: { content: "Answer" } }] }));
  }
  expect((await pending).statusCode).toBe(200);
  expect((await post("same question", request)).json()).toEqual({ content: "Answer" });
  expect((await post("different question", request)).statusCode).toBe(409);
  expect(app.services.store.findChatTurn(id, request)).toHaveLength(2);
  expect((await post("same question")).statusCode).toBe(200);
  expect(
    sent(1)
      .slice(-3)
      .map((m) => m.content),
  ).toEqual(["same question", "Answer", "same question"]);
  id = (await app.services.engine.createSession()).id;
  expect((await post("same question", request)).statusCode).toBe(200);
  expect(model).toHaveBeenCalledTimes(3);
  expect(sent(2)).toHaveLength(2);
});

it("[context.chatrecall] merges only covered quotes from the same recalled event and keeps unseen lines", async () => {
  const { store } = app.services;
  const early = turn(
    "Please remember MARIGOLD. Please keep ORANGE " + "x".repeat(104) + " tail-visible.",
    "Decision: use CRIMSON.\n" + "x".repeat(250) + "\nBudget: unseen",
  );
  for (let i = 0; i < 30; i++) turn("filler " + i, "z".repeat(180));
  store.changeContext(id, {
    action: "set",
    version: 0,
    profile: "balanced",
    inherit: true,
    recall: true,
    pins: [early.assistant],
  });
  expect((await post("next question")).statusCode).toBe(200);
  const projection = JSON.stringify(sent(0));
  for (const token of ["MARIGOLD", "ORANGE", "tail-visible", "CRIMSON", "unseen"])
    expect(projection.split(token)).toHaveLength(2);
  expect(store.sessionMessages(id, early.assistant + 1).messages.at(-1)?.payload.content).toContain(
    "CRIMSON",
  );
});

it("keeps all four pins and still finds a direct historical answer beyond its brief", async () => {
  const { store } = app.services;
  const past = turn("獨角鯨", "Archived. ".repeat(55) + "The route is CEDAR42.");
  const pins = ["Dahlia", "Raven", "Sage", "Lime"].map(
    (label) => turn(label, label + "-pinned").assistant,
  );
  turn("獨角鯨", "Hidden answer", { failed: true });
  turn("獨角鯨", "Foreign answer", {}, (await app.services.engine.createSession()).id);
  for (let i = 0; i < 38; i++) turn("unrelated " + i, "filler ".repeat(24));
  store.changeContext(id, {
    action: "set",
    version: 0,
    profile: "balanced",
    inherit: true,
    recall: true,
    pins,
  });
  expect((await post("獨角鯨的路線？")).statusCode).toBe(200);
  const projection = JSON.stringify(sent(0));
  expect(projection).toContain("CEDAR42");
  expect(projection).not.toMatch(/Hidden answer|Foreign answer/);
  for (const label of ["Dahlia", "Raven", "Sage", "Lime"])
    expect(projection).toContain(label + "-pinned");
  expect(projection.split("CEDAR42")).toHaveLength(2);
  expect(store.sessionMessages(id, past.assistant + 1).messages.at(-1)?.payload.content).toContain(
    "CEDAR42",
  );
});
it("recalls isolated Han labels but does not match unrelated single characters in a phrase", async () => {
  const { rankCards } = await import("../src/context/memory-map.js");
  const card = { group: 1, question: 1, answer: 2, title: "青", brief: "H7204" };
  expect(rankCards([card], "「青」對應哪一個？", [])).toEqual([card]);
  expect(rankCards([card], "青年政策", [])).toEqual([]);
});
