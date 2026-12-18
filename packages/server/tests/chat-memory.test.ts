// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { estimateTokens } from "../src/context/budget.js";
import { createApp } from "../src/http/app.js";
import type { ChatModelMessage } from "../src/http/attachments.js";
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
  expect(store.listEvents(id).slice(0, -2)).toEqual(history);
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
