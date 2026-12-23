// SPDX-License-Identifier: Apache-2.0
import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import { ScrapyardClient } from "@scrapyard/client";
import { planEnvelope } from "@scrapyard/client/presentation";
import { execa } from "execa";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { workspaceUpdates } from "../src/http/workspace-updates.js";
import { OpenAICompatiblePlanningModel } from "../src/model/openai.js";
import { createPlan, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let f: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
let model: FakePlanningModel;
const url = "/v1/workspace/tasks";
const read = async () => (await app.inject({ url })).json();
const submit = (payload: object) => app.inject({ url, method: "POST", payload });
beforeEach(async () => {
  f = await fixtureWorkspace();
  model = new FakePlanningModel();
  app = createApp(f.settings, model);
});
afterEach(async () => {
  await app.close();
  await f.cleanup();
});
async function target() {
  return {
    repoId: "demo",
    base: "head" as const,
    sha: (await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoPath })).stdout,
    objective: "/approve",
    requestId: randomUUID(),
  };
}
it("[hub.inbox] projects only coding sessions and tracks steps, pauses, approvals and failures without diagnostics", async () => {
  const { engine, store, controls } = app.services;
  await engine.createSession();
  const { id } = await engine.createSession("demo");
  const idle = await engine.createSession("demo");
  const group = { name: "Delivery", base: "head", repoIds: ["demo"] };
  await app.inject({ url: "/v1/workspace/projects/groups", method: "POST", payload: group });
  await engine.submitPlan(id, createPlan("Ship the fix"));
  expect(await read()).toMatchObject({
    groups: [group],
    tasks: [
      {
        id,
        state: "WAITING_APPROVAL",
        attention: true,
        decisions: 1,
        done: 0,
        total: 1,
        title: "Ship the fix",
      },
      { id: idle.id, state: "IDLE", attention: false },
    ],
  });
  await engine.resolveApproval(id, true, engine.store.currentPlanSeq(id));
  expect((await read()).tasks[0]).toMatchObject({
    id,
    state: "PENDING",
    attention: true,
    decisions: 0,
  });
  const run = store.getOrchestratorRunId(id);
  const task = store.claimReadyTask(id, run, 30000)!;
  expect((await read()).tasks[0]).toMatchObject({ id, state: "IN_PROGRESS", step: task.title });
  controls.pause(id);
  expect((await read()).tasks[0].state).toBe("PAUSED");
  controls.resume(id);
  store.updateTask(task.id, id, "BLOCKED", run, { error: "private diagnostic" });
  const inbox = await read();
  expect(inbox.tasks[0]).toMatchObject({ id, state: "BLOCKED", attention: true, step: task.title });
  expect(JSON.stringify(inbox)).not.toContain("private diagnostic");
  expect(JSON.stringify(inbox)).not.toContain(f.root);
  expect(JSON.stringify(inbox)).not.toContain("verification");
});
it("[hub.dispatch] accepts a pinned PLAN before model completion, folds concurrent retries and persists the receipt", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const generate = model.generatePlan.bind(model);
  const calls = vi.spyOn(model, "generatePlan").mockImplementation(async (...args) => {
    await pending;
    return generate(...args);
  });
  const input = await target();
  try {
    const responses = await Promise.all([submit(input), submit(input)]);
    expect(responses.map((r) => r.statusCode)).toEqual([202, 202]);
    const { id } = responses[0]!.json();
    expect(responses[1]!.json()).toEqual({ id });
    await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(1));
    expect((await read()).tasks).toMatchObject([{ id, state: "PLANNING", title: "/approve" }]);
    expect((await submit({ ...input, objective: "Other" })).statusCode).toBe(409);
    release();
    await vi.waitFor(async () => expect((await read()).tasks[0].state).toBe("WAITING_APPROVAL"));
    expect(app.services.engine.getSession(id)).toMatchObject({
      workflowMode: "PLAN",
      plan: { objective: "/approve" },
    });
    expect(app.services.store.sessionMessages(id).messages.map((m) => m.payload.role)).toEqual([
      "user",
      "assistant",
    ]);
    const transcript = app.services.store.sessionMessages(id).messages;
    expect(transcript[0]?.payload.content).toBe("/plan /approve");
    expect(transcript[1]?.payload.content).toBe(
      planEnvelope(id, app.services.engine.taskRoute(id).steps),
    );
    await app.close();
    app = createApp(f.settings, model);
    expect((await submit(input)).json()).toEqual({ id });
    expect(calls).toHaveBeenCalledTimes(1);
    expect(app.services.engine.listSessions()).toHaveLength(1);
  } finally {
    release();
  }
});
it("[hub.guard] rejects stale bases, unregistered repos, extra controls and revoked devices, and exposes failed plans for review", async () => {
  const input = await target();
  const access = new WebAccess(app.services.store.database);
  const device = access.issueDevice();
  const headers = { authorization: "Bearer " + device.token };
  expect((await app.inject({ url, headers })).statusCode).toBe(200);
  expect(
    (await app.inject({ url, headers, method: "POST", payload: { ...input, act: true } }))
      .statusCode,
  ).toBe(400);
  access.forget(device.token);
  for (const method of ["GET", "POST"] as const)
    expect((await app.inject({ url, headers, method })).statusCode).toBe(401);
  expect((await submit({ ...input, sha: "0".repeat(40) })).statusCode).toBe(409);
  expect((await submit({ ...input, repoId: "../demo" })).statusCode).toBe(400);
  expect((await submit({ ...input, repoId: "missing" })).statusCode).toBeGreaterThanOrEqual(400);
  expect(app.services.engine.listSessions()).toHaveLength(0);
  vi.spyOn(model, "generatePlan").mockRejectedValue(new Error("private diagnostic"));
  const { id } = (await submit(input)).json();
  await vi.waitFor(async () =>
    expect((await read()).tasks).toMatchObject([{ id, state: "FAILED", attention: true }]),
  );
  expect(JSON.stringify(await read())).not.toContain("private diagnostic");
  expect(app.services.store.listEvents(id).some((e) => e.eventType === "FAILED")).toBe(true);
});
it("[hub.live] notifies other sessions of step changes without sending their content", async () => {
  const { engine, store } = app.services;
  const current = await engine.createSession();
  const { id } = await engine.createSession("demo");
  await engine.submitPlan(id, createPlan());
  await engine.resolveApproval(id, true, engine.store.currentPlanSeq(id));
  const feed = workspaceUpdates(store, current.id);
  try {
    feed.read();
    store.claimReadyTask(id, store.getOrchestratorRunId(id), 30000);
    await vi.waitFor(() => expect(feed.readableLength).toBeGreaterThan(0));
    const text = feed.read().toString();
    expect(text).toContain('"tasks":true');
    expect(text).toContain('"project":false');
    expect(text).not.toContain(id);
  } finally {
    feed.destroy();
  }
});

it("[hub.isolation] allocates different task keys when the planner repeats the same UUID across worktrees", async () => {
  await app.close();
  const plan = createPlan("Same task");
  const planner = new OpenAICompatiblePlanningModel("http://127.0.0.1", "fixture", "local", 10);
  app = createApp(f.settings, planner);
  const input = await target();
  vi.stubGlobal("fetch", async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(plan) } }] }),
  );
  try {
    const accepted = await Promise.all([
      submit(input),
      submit({ ...input, requestId: randomUUID() }),
    ]);
    const ids = accepted.map((r) => r.json().id);
    await vi.waitFor(async () =>
      expect((await read()).tasks.every((t: { state: string }) => t.state !== "PLANNING")).toBe(
        true,
      ),
    );
    const sessions = ids.map((id) => app.services.engine.getSession(id));
    expect(sessions.map((s) => s.status)).toEqual(["WAITING_APPROVAL", "WAITING_APPROVAL"]);
    expect(new Set(sessions.map((s) => s.plan?.tasks[0]?.id)).size).toBe(2);
    expect(new Set(sessions.map((s) => s.worktreePath)).size).toBe(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("[hub.recovery] bounds background work, reports interrupted submissions and never replays model calls on restart", async () => {
  await app.close();
  app = createApp({ ...f.settings, maxConcurrentSessions: 1 }, model);
  const input = await target();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const generate = model.generatePlan.bind(model);
  const calls = vi.spyOn(model, "generatePlan").mockImplementation(async (...args) => {
    await pending;
    return generate(...args);
  });
  const client = new ScrapyardClient(await app.listen({ host: "127.0.0.1", port: 0 }));
  try {
    const { id } = await client.submitTask(input);
    expect((await client.taskCenter()).tasks[0]?.id).toBe(id);
    await expect(client.submitTask({ ...input, requestId: randomUUID() })).rejects.toThrow("409");
    expect(app.services.store.listSessions()).toHaveLength(1);
  } finally {
    release();
  }
  const { engine, store } = app.services;
  const stale = await engine.createSession("demo");
  store.appendEvent(stale.id, store.getOrchestratorRunId(stale.id), "MODEL_REQUESTED", {
    objective: "Lost plan",
  });
  await app.close();
  app = createApp(f.settings, model);
  expect((await read()).tasks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: stale.id, state: "INTERRUPTED", attention: true }),
    ]),
  );
  expect(calls).toHaveBeenCalledTimes(1);
});
it("[hub.approvals] counts pending tools without exposing their payload and clears a cancelled decision", async () => {
  const { engine, approvals, store } = app.services;
  const { id } = await engine.createSession("demo");
  const controller = new AbortController();
  const decision = approvals.requestApproval(id, store.getOrchestratorRunId(id), {
    signal: controller.signal,
    tool: "terminal.exec",
    summary: "private operation",
  });
  try {
    const list = await read();
    expect(list.tasks[0]).toMatchObject({
      state: "WAITING_APPROVAL",
      attention: true,
      decisions: 1,
    });
    expect(JSON.stringify(list)).not.toContain("private operation");
  } finally {
    controller.abort();
    await expect(decision).rejects.toThrow("cancelled");
  }
  expect((await read()).tasks[0]).toMatchObject({ state: "IDLE", decisions: 0 });
});
it("[hub.archive] keeps an archived decision visible and distinguishes completed steps from a closed session", async () => {
  const { engine, store } = app.services;
  const { id } = await engine.createSession("demo");
  await engine.submitPlan(id, createPlan("Before"));
  store.organizeConversation(id, { action: "rename", title: "After" }, "VSCODE");
  store.organizeConversation(id, { action: "archive" }, "WEB");
  expect((await read()).tasks[0]).toMatchObject({
    archived: true,
    title: "After",
    state: "WAITING_APPROVAL",
    attention: true,
  });
  await engine.resolveApproval(id, true, engine.store.currentPlanSeq(id));
  const run = store.getOrchestratorRunId(id);
  const task = store.claimReadyTask(id, run, 30000)!;
  store.updateTask(task.id, id, "DONE", run);
  expect((await read()).tasks[0]).toMatchObject({
    archived: true,
    title: "After",
    state: "STEPS_DONE",
    done: 1,
  });
  store.organizeConversation(id, { action: "restore" }, "WEB");
  expect((await read()).tasks[0].archived).not.toBe(true);
});
