// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { type RpcSocket, ScrapyardRpcClient } from "@scrapyard/client";
import {
  conversationCatalogSchema,
  maxSessionTitleLength,
  sessionOrganizationSchema,
  workspaceSessionSchema,
} from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { createPlan, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
let headers: { authorization: string };
const start = () => createApp(fixture.settings, new FakePlanningModel());
const path = (id: string) => "/v1/sessions/" + id;
const post = (id: string, payload: object) =>
  app.inject({ method: "POST", url: path(id) + "/organize", headers, payload });
const read = async (id: string) =>
  workspaceSessionSchema.parse((await app.inject({ url: path(id), headers })).json());
beforeEach(async () => {
  fixture = await fixtureWorkspace();
  fixture.settings.apiToken = "local-fixture";
  app = start();
  headers = {
    authorization: "Bearer " + new WebAccess(app.services.store.database).issueDevice().token,
  };
});
afterEach(async () => {
  await app.close();
  await fixture.cleanup();
});

it("[sessions.organize] validates paired changes, preserves history and projects the latest chat or project metadata after restart", async () => {
  const { store, engine } = app.services;
  const { id } = await engine.createSession();
  const other = await engine.createSession("demo");
  const run = store.getOrchestratorRunId(id);
  store.appendEvent(id, run, "SESSION_CHAT", { role: "user", content: "First prompt" });
  const original = store.listEvents(id);
  expect((await read(id)).title).toBe("First prompt");
  expect(
    (
      await app.inject({
        method: "POST",
        url: path(id) + "/organize",
        payload: { action: "archive" },
      })
    ).statusCode,
  ).toBe(401);
  expect((await post(randomUUID(), { action: "archive" })).statusCode).toBe(404);
  for (const payload of [
    { action: "rename" },
    { action: "rename", title: 1 },
    { action: "rename", title: "x".repeat(maxSessionTitleLength + 1) },
    { action: "rename", title: "x\n" },
    { action: "rename", title: "x\u202ey" },
    { action: "archive", title: "hidden" },
    { action: "restore", sessionId: other.id },
    { action: "delete" },
  ])
    expect((await post(id, payload)).statusCode).toBe(400);
  expect(store.listEvents(id)).toEqual(original);
  const renamed = { sessionId: id, title: "保留工作", archived: false };
  expect((await post(id, { action: "rename", title: "  保留工作  " })).json()).toEqual(renamed);
  expect((await post(id, { action: "archive" })).json()).toEqual({ ...renamed, archived: true });
  await post(id, { action: "archive" });
  expect(store.listEvents(id).slice(0, original.length)).toEqual(original);
  expect(
    store
      .listEvents(id)
      .slice(original.length)
      .map((e) => e.eventType),
  ).toEqual(["SESSION_ORGANIZED", "SESSION_ORGANIZED"]);
  expect(store.sessionMessages(id).messages).toHaveLength(1);
  expect(() => store.getSession(id)).toThrow("Choose a repository");
  expect((await read(other.id)).archived).toBeUndefined();
  await app.close();
  app = start();
  expect(await read(id)).toMatchObject({
    id,
    title: renamed.title,
    archived: true,
    executionMode: "CHAT_ONLY",
  });
  expect(await app.services.engine.attachRepository(id, "demo")).toMatchObject({
    id,
    title: renamed.title,
    archived: true,
  });
  expect((await post(id, { action: "rename", title: "  " })).json()).toEqual({
    sessionId: id,
    title: null,
    archived: true,
  });
  expect((await post(id, { action: "restore" })).json()).toEqual({
    sessionId: id,
    title: null,
    archived: false,
  });
  expect(await read(id)).toMatchObject({
    title: "First prompt",
    archived: false,
    executionMode: "REMOTE_REPO",
  });
  const access = new WebAccess(app.services.store.database);
  access.forget(headers.authorization.slice(7));
  expect((await post(id, { action: "archive" })).statusCode).toBe(401);
  expect(app.services.store.getSession(id).archived).toBe(false);
});

it("[sessions.sync] refreshes the IDE catalog and the browser feed without affecting tasks, plan approval or pending tools", async () => {
  const { store, engine, approvals } = app.services;
  const { id } = await engine.createSession("demo");
  await engine.submitPlan(id, createPlan());
  const tasks = store.listTasks(id);
  const controller = new AbortController();
  const decision = approvals.requestApproval(id, store.getOrchestratorRunId(id), {
    tool: "terminal.exec",
    summary: "private approval",
    signal: controller.signal,
  });
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  const client = new ScrapyardRpcClient(
    base.replace(/^http/, "ws") + "/v1/ws",
    (url) =>
      new WebSocket(url, {
        headers: { authorization: "Bearer " + fixture.settings.apiToken },
      }) as unknown as RpcSocket,
  );
  const feed = new AbortController();
  try {
    await client.connect();
    await client.call("session.catalog", {});
    const notices: unknown[] = [];
    client.onEvent((event) => notices.push(event));
    const response = await fetch(base + "/v1/workspace/updates?sessionId=" + id, {
      headers,
      signal: AbortSignal.any([feed.signal, AbortSignal.timeout(4000)]),
    });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const updates = async () => {
      let data = "";
      while (!data.includes("\n\n")) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Workspace update feed closed early");
        data += Buffer.from(chunk.value).toString();
      }
      return JSON.parse(data.slice("data: ".length).split("\n\n")[0]!);
    };
    await updates();
    await expect(
      client.call("session.organize", { sessionId: id, action: "archive", status: "COMPLETED" }),
    ).rejects.toThrow();
    expect((await post(id, { action: "archive" })).statusCode).toBe(200);
    await vi.waitFor(() =>
      expect(notices).toEqual([{ event: "session.catalog.changed", payload: {} }]),
    );
    const change = {
      catalog: true,
      project: false,
      review: false,
      messages: false,
      route: false,
      operations: false,
    };
    expect(await updates()).toEqual(change);
    const current = { id, archived: true, pendingToolApprovals: 1, status: "WAITING_APPROVAL" };
    expect(conversationCatalogSchema.parse(await client.call("session.catalog", {}))).toMatchObject(
      [current],
    );
    const title = "待核准專案";
    expect(
      sessionOrganizationSchema.parse(
        await client.call("session.organize", { sessionId: id, action: "rename", title }),
      ),
    ).toEqual({ sessionId: id, title, archived: true });
    expect(await updates()).toEqual(change);
    const web = await app.inject({ url: "/v1/sessions?approvals=counts", headers });
    expect(web.json()).toMatchObject([{ ...current, title }]);
    expect(web.body).not.toContain("private approval");
    expect(await client.call("session.list", {})).toMatchObject({
      sessions: [{ id, title, archived: true }],
    });
    expect(await client.call("session.organize", { sessionId: id, action: "restore" })).toEqual({
      sessionId: id,
      title,
      archived: false,
    });
    expect(await read(id)).toMatchObject({
      title,
      archived: false,
      status: "WAITING_APPROVAL",
      workflowMode: "PLAN",
    });
    expect(store.listTasks(id)).toEqual(tasks);
    expect(approvals.listPending(id)).toHaveLength(1);
    expect(
      store
        .listEvents(id)
        .filter((e) => e.eventType === "SESSION_ORGANIZED")
        .map((e) => e.sourceClient),
    ).toEqual(["WEB", "VSCODE", "VSCODE"]);
  } finally {
    feed.abort();
    client.close();
    controller.abort();
    await expect(decision).rejects.toThrow("cancelled");
  }
});
