// SPDX-License-Identifier: Apache-2.0

import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { planSpecSchema } from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app.js";
import { OpenAICompatiblePlanningModel } from "../src/model/openai.js";
import { ContinuousRunner } from "../src/persistence/continuous-runner.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

function graph() {
  const a = randomUUID(),
    b = randomUUID();
  return {
    objective: "Repair",
    summary: "Prepare, then verify",
    tasks: [
      { id: b, title: "verify", verification: "checks pass", dependencies: [a] },
      { id: a, title: "prepare", verification: "fixture ready" },
    ],
  };
}
let f: Awaited<ReturnType<typeof fixtureWorkspace>>,
  app: ReturnType<typeof createApp>,
  model: FakeAgentModel;
const make = () => createApp(f.settings, new FakePlanningModel(), model);
beforeEach(async () => {
  f = await fixtureWorkspace();
  model = new FakeAgentModel();
  app = make();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await app.close();
  await f.cleanup();
});
it("[workflow.edges] preserves forward references across model remapping, restart, fork and dispatch", async () => {
  const input = graph();
  vi.stubGlobal("fetch", async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(input) } }] }),
  );
  const { plan } = await new OpenAICompatiblePlanningModel(
    "http://127.0.0.1",
    "stub",
    "",
    1,
  ).generatePlan("synthetic", "fixture");
  expect(plan.tasks[0]).toMatchObject({ dependencies: [plan.tasks[1]!.id] });
  expect(plan.tasks[1]!.id).not.toBe(input.tasks[1]!.id);
  const { id } = await app.services.engine.createSession("demo");
  await app.services.engine.submitPlan(id, plan);
  await app.close();
  app = make();
  const { store, engine } = app.services;
  const copy = await engine.forkSession(id);
  expect(copy.plan!.tasks[0]!.dependencies).toEqual([copy.plan!.tasks[1]!.id]);
  expect(copy.plan!.tasks[1]!.id).not.toBe(plan.tasks[1]!.id);
  await engine.resolveApproval(id, true, engine.store.currentPlanSeq(id));
  const run = store.getOrchestratorRunId(id);
  const first = store.claimReadyTask(id, run, 60000)!;
  expect(first.title).toBe("prepare");
  expect(store.claimReadyTask(id, run, 60000)).toBeNull();
  store.updateTask(first.id, id, "DONE", run);
  expect(store.claimReadyTask(id, run, 60000)?.title).toBe("verify");
});
it("[workflow.constraints] rejects cycles, foreign dependencies and ambiguous identifiers", () => {
  const p = graph(),
    [b, a] = p.tasks as [(typeof p.tasks)[number], (typeof p.tasks)[number]];
  expect(planSpecSchema.safeParse(p).success).toBe(true);
  for (const dependencies of [[b.id], [a.id], [randomUUID()], [b.id, b.id]]) {
    expect(planSpecSchema.safeParse({ ...p, tasks: [b, { ...a, dependencies }] }).success).toBe(
      false,
    );
  }
  expect(planSpecSchema.safeParse({ ...p, tasks: [a, a] }).success).toBe(false);
});

const send = async (payload: object) =>
  app.inject({ method: "POST", url: "/v1/workspace/workflow", payload });
it("[workflow.doctor] resolves alternate capabilities and graph readiness without starting an MCP process", async () => {
  const { engine, mcpHub, integrations } = app.services;
  const { id: sessionId } = await engine.createSession("demo");
  const input = { sessionId, action: "read" };
  const inspect = vi.spyOn(mcpHub, "catalog");
  await engine.submitPlan(sessionId, graph());
  const r = await send(input);
  expect(r.statusCode).toBe(200);
  const report = r.json();
  expect(report.nodes.map((n: { title: string }) => n.title)).toEqual(["prepare", "verify"]);
  expect(report.nodes[1]).toMatchObject({ depth: 1, waiting: [report.nodes[0].id] });
  expect(report.capabilities[0]).toMatchObject({
    provider: "code_search.search",
    state: "available",
  });
  integrations.set(sessionId, "plugin", "scrapyard-code-search", false);
  const disabled = await send(input);
  expect(disabled.json().capabilities[0]).toMatchObject({ state: "fallback" });
  expect(disabled.body).not.toContain(f.repoPath);
  expect(inspect).not.toHaveBeenCalled();
  expect((await send({ ...input, source: "SYSTEM" })).statusCode).toBe(400);
  expect((await send({ ...input, sessionId: (await engine.createSession()).id })).statusCode).toBe(
    409,
  );
});

import { createToonCodec } from "../src/plugins/agent-messages.js";

it("[workflow.queue] locks a versioned future-task inbox at claim and rejects stale or forged updates", async () => {
  const { engine, store } = app.services;
  const { id: sessionId } = await engine.createSession("demo"),
    p = graph();
  await engine.submitPlan(sessionId, p);
  const read = async () => (await send({ action: "read", sessionId })).json();
  const first = await read();
  const taskId = p.tasks[0]!.id;
  const input = {
    action: "add",
    sessionId,
    planSeq: first.planSeq,
    taskId,
    id: randomUUID(),
    text: "Later only",
    audience: "coder",
  };
  expect((await send({ ...input, author: "orchestrator" })).statusCode).toBe(400);
  expect((await send({ ...input, taskId: randomUUID() })).statusCode).toBe(409);
  await engine.resolveApproval(sessionId, true, engine.store.currentPlanSeq(sessionId));
  const run = store.getOrchestratorRunId(sessionId),
    other = store.claimReadyTask(sessionId, run, 60000)!;
  expect((await send(input)).statusCode).toBe(200);
  expect((await send(input)).json().notes).toHaveLength(1);
  const { version } = (await read()).notes[0];
  const edit = { ...input, action: "edit", version, text: "Revised" };
  expect((await send(edit)).statusCode).toBe(200);
  expect((await send(edit)).statusCode).toBe(409);
  const extra = { ...input, id: randomUUID(), audience: "board" };
  const extraVersion = (await send(extra)).json().notes[1].version;
  const { text: _, audience: __, ...revoke } = extra;
  expect(
    (await send({ ...revoke, action: "withdraw", version: extraVersion })).json().notes[1]
      .withdrawn,
  ).toBe(true);
  expect((await send({ ...input, taskId: other.id, id: randomUUID() })).statusCode).toBe(409);
  expect(store.listSteering(sessionId, true)).toHaveLength(0);
  store.updateTask(other.id, sessionId, "DONE", run);
  expect(store.claimReadyTask(sessionId, run, 60000)?.id).toBe(taskId);
  expect((await send({ ...input, id: randomUUID() })).statusCode).toBe(409);
});
it("[workflow.delivery] sends the durable audience-specific brief via TOON only to its model run", async () => {
  const { engine } = app.services;
  const { id: sessionId } = await engine.createSession("demo");
  const p = graph();
  p.tasks.shift();
  await engine.submitPlan(sessionId, p);
  const read = async () => (await send({ action: "read", sessionId })).json();
  const { planSeq } = await read();
  for (const audience of ["coder", "verifier", "board", "explorer"]) {
    expect(
      (
        await send({
          action: "add",
          sessionId,
          taskId: p.tasks[0]!.id,
          id: randomUUID(),
          audience,
          text: "marker-" + audience,
          planSeq,
        })
      ).statusCode,
    ).toBe(200);
  }
  await app.close();
  app = make();
  const spy = vi.spyOn(model, "step");
  await app.services.engine.resolveApproval(
    sessionId,
    true,
    app.services.engine.store.currentPlanSeq(sessionId),
  );
  await app.services.multiAgent.executeReadyTasks(sessionId, { profile: "fast" });
  expect(spy.mock.calls.some(([a]) => a.role === "coder")).toBe(true);
  for (const [agent, turn] of spy.mock.calls) {
    const notes = turn.artifacts.plannedGuidance;
    expect(notes).toEqual([expect.objectContaining({ text: "marker-" + agent.role })]);
    const codec = createToonCodec();
    const wire = codec.handoff(agent, turn);
    expect(wire.task).toContain("marker-" + agent.role);
    expect(wire.task).not.toContain("marker-board");
    expect(codec.handoff(agent, turn)).toEqual(wire);
  }
  const report = await read();
  expect(report.notes[0].receipts[0].role).toBe("coder");
  expect(report.notes[2].receipts).toEqual([]);
  expect(report.notes[3].receipts).toEqual([]);
});

it("[workflow.planner] binds model guidance to remapped IDs, with no inheritance on fork or replacement", async () => {
  await app.close();
  const input = graph();
  Object.assign(input.tasks[0]!, {
    guidance: [
      { audience: "verifier", text: "Check coverage" },
      { audience: "coder", text: "Handle boundary" },
    ],
  });
  const planner = new OpenAICompatiblePlanningModel("http://127.0.0.1", "stub", "", 1);
  vi.stubGlobal("fetch", async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(input) } }] }),
  );
  app = createApp(f.settings, planner, model);
  const { engine, store } = app.services;
  const { id } = await engine.createSession("demo");
  const plan = await engine.generatePlan(id, "test fixture");
  const { planSeq, notes } = store.workflowInbox(id);
  expect(notes[0]).toMatchObject({
    author: "orchestrator",
    taskId: plan.tasks[0]!.id,
    audience: "verifier",
  });
  expect(notes).toHaveLength(2);
  expect(notes[1]).toMatchObject({
    author: "orchestrator",
    taskId: plan.tasks[0]!.id,
    audience: "coder",
  });
  expect(store.workflowInbox((await engine.forkSession(id)).id).notes).toEqual([]);
  await engine.submitPlan(id, plan);
  expect(store.workflowInbox(id).notes).toEqual([]);
  expect(
    (
      await send({
        action: "add",
        sessionId: id,
        taskId: plan.tasks[0]!.id,
        id: randomUUID(),
        audience: "coder",
        text: "stale",
        planSeq,
      })
    ).statusCode,
  ).toBe(409);
});

it("[workflow.peer] accepts only direct peer handoffs from a verified winner and delivers them on the next task", async () => {
  const { engine, store, multiAgent } = app.services;
  const { id: sessionId } = await engine.createSession("demo");
  const p = graph(),
    child = p.tasks[0]!.id,
    source = p.tasks[1]!.id;
  await engine.submitPlan(sessionId, p);
  await engine.resolveApproval(sessionId, true, engine.store.currentPlanSeq(sessionId));
  const base = model.step.bind(model);
  const spy = vi.spyOn(model, "step").mockImplementation(async (agent, turn, tools) => {
    const result = await base(agent, turn, tools);
    if (agent.role === "coder" && result.step.type === "final") {
      if (turn.objective === "prepare") {
        result.step.artifact = {
          ...result.step.artifact,
          handoffs: [
            { taskId: child, audience: "coder", text: "peer-marker" },
            { taskId: randomUUID(), audience: "coder", text: "foreign-marker" },
          ],
        };
      } else {
        const patch =
          "diff --git a/hello.txt b/hello.txt\n--- a/hello.txt\n+++ b/hello.txt\n@@ -1,2 +1,3 @@\n hello\n scrapyard\n+verified\n";
        result.step.artifact = {
          patch,
          handoffs: [{ taskId: source, audience: "admin", text: "hidden-marker" }],
        };
        result.step.content = patch;
      }
    }
    return result;
  });
  const run = await multiAgent.executeReadyTasks(sessionId, { profile: "fast" });
  expect(run.completedTaskIds).toEqual([source, child]);
  const both = spy.mock.calls.filter(([a]) => a.role === "coder");
  const [first, second] = both;
  expect(first![1].artifacts.downstream).toEqual([{ taskId: child, title: "verify" }]);
  expect(createToonCodec().handoff(first![0], first![1]).task).toContain(child);
  expect(second![1].artifacts.downstream).toBeUndefined();
  for (const [agent, turn] of spy.mock.calls) {
    if (agent.role === "coder" && turn.objective === "verify")
      expect(turn.artifacts.plannedGuidance).toEqual([
        expect.objectContaining({ text: "peer-marker", author: "coder" }),
      ]);
    else expect(turn.artifacts.plannedGuidance).toBeUndefined();
  }
  const report = (await send({ action: "read", sessionId })).json();
  expect(report.notes).toMatchObject([
    { taskId: child, sourceTask: source, author: "coder", receipts: [{ role: "coder" }] },
  ]);
  expect(
    store
      .listEvents(sessionId)
      .filter((e) => e.eventType === "WORKFLOW_HANDOFF_REJECTED")
      .map((e) => e.payload),
  ).toEqual([
    { taskId: source, reason: "not-dependent" },
    { taskId: child, reason: "invalid" },
  ]);
});

it("[workflow.winner] discards losing parallel coders' notes even when both candidates pass verification", async () => {
  const { engine, store, multiAgent } = app.services;
  const { id } = await engine.createSession("demo");
  const plan = graph();
  await engine.submitPlan(id, plan);
  await engine.resolveApproval(id, true, engine.store.currentPlanSeq(id));
  const base = model.step.bind(model);
  const submitted = new Set<string>();
  vi.spyOn(model, "step").mockImplementation(async (agent, turn, tools) => {
    const result = await base(agent, turn, tools);
    if (agent.role === "coder" && result.step.type === "final") {
      if (turn.objective === "prepare") {
        submitted.add(turn.agentRunId);
        result.step.artifact = {
          ...result.step.artifact,
          handoffs: [{ taskId: plan.tasks[0]!.id, audience: "verifier", text: turn.agentRunId }],
        };
      } else {
        const patch =
          "diff --git a/hello.txt b/hello.txt\n--- a/hello.txt\n+++ b/hello.txt\n@@ -1,2 +1,3 @@\n hello\n scrapyard\n+verified\n";
        result.step.artifact = { patch };
        result.step.content = patch;
      }
    }
    return result;
  });
  const run = await multiAgent.executeReadyTasks(id, { profile: "thorough" });
  expect(run.completedTaskIds).toHaveLength(2);
  expect(submitted.size).toBeGreaterThan(1);
  const source = store.listTasks(id).find((t) => t.id === plan.tasks[1]!.id)!;
  const winner = source.artifact!.winner as { agentRunId: string };
  expect(submitted.has(winner.agentRunId)).toBe(true);
  expect(store.workflowInbox(id).notes.map((n) => n.text)).toEqual([winner.agentRunId]);
});

it("[workflow.gate] persists a hold, keeps other branches runnable and does not spin or bypass approval", async () => {
  const { engine } = app.services;
  const { id: sessionId } = await engine.createSession("demo");
  const p = graph();
  const independent = randomUUID();
  p.tasks.push({ id: independent, title: "independent", verification: "fixture" });
  await engine.submitPlan(sessionId, p);
  const { planSeq } = app.services.store.workflowInbox(sessionId);
  const taskId = p.tasks[1]!.id;
  const gate = { action: "gate", sessionId, planSeq, taskId, attempt: 0, held: true, version: 0 };
  const held = await send(gate);
  expect(held.statusCode).toBe(200);
  expect(held.json().mode).toBe("PLAN");
  const version = app.services.store.workflowInbox(sessionId).gates.get(taskId)!.version;
  expect((await send(gate)).statusCode).toBe(409);
  await engine.resolveApproval(sessionId, true, engine.store.currentPlanSeq(sessionId));
  await app.close();
  app = make();
  const { store, multiAgent } = app.services;
  const run = store.getOrchestratorRunId(sessionId);
  const before = (await send({ action: "read", sessionId }))
    .json()
    .nodes.map((n: { id: string }) => n.id);
  expect(store.claimReadyTask(sessionId, run, 60000)?.id).toBe(independent);
  store.updateTask(independent, sessionId, "DONE", run);
  expect(store.claimReadyTask(sessionId, run, 60000)).toBeNull();
  const spy = vi.spyOn(multiAgent, "executeReadyTasks");
  const runner = new ContinuousRunner(store, multiAgent, {
    intervalMs: 5000,
    onError: (e) => {
      throw e;
    },
  });
  await runner.tick();
  expect(spy).not.toHaveBeenCalled();
  expect(
    (
      await send({
        action: "add",
        sessionId,
        taskId,
        id: randomUUID(),
        text: "review",
        audience: "verifier",
        planSeq,
      })
    ).statusCode,
  ).toBe(200);
  const release = { ...gate, held: false, version };
  expect((await send({ ...release, planSeq: planSeq + 1 })).statusCode).toBe(409);
  expect((await send(release)).statusCode).toBe(200);
  expect(store.claimReadyTask(sessionId, run, 60000)?.id).toBe(taskId);
  expect(
    (await send({ action: "read", sessionId })).json().nodes.map((n: { id: string }) => n.id),
  ).toEqual(before);
  const now = store.workflowInbox(sessionId).gates.get(taskId)!.version;
  expect((await send({ ...gate, version: now, attempt: 1 })).statusCode).toBe(409);
  await runner.stop();
});

it("[workflow.recovery] preserves the failure, scopes extra guidance to exactly one retry and locks earlier notes", async () => {
  const { engine, store, multiAgent } = app.services;
  const { id: sessionId } = await engine.createSession("demo");
  const p = graph();
  p.tasks.shift();
  const taskId = p.tasks[0]!.id;
  await engine.submitPlan(sessionId, p);
  const { planSeq } = store.workflowInbox(sessionId);
  const initial = {
    action: "add",
    sessionId,
    planSeq,
    taskId,
    id: randomUUID(),
    audience: "coder",
    text: "original",
  };
  const original = (await send(initial)).json().notes[0];
  const extra = { ...initial, id: randomUUID(), retryFor: 2, text: "try-second-only" };
  expect((await send(extra)).statusCode).toBe(409);
  await engine.resolveApproval(sessionId, true, engine.store.currentPlanSeq(sessionId));
  const base = model.step.bind(model);
  let failing = true;
  const calls: unknown[] = [];
  vi.spyOn(model, "step").mockImplementation(async (a, t, tools) => {
    if (a.role === "coder") {
      calls.push(t.artifacts.plannedGuidance);
      if (failing) throw Error("synthetic stop");
    }
    return base(a, t, tools);
  });
  const execute = () => multiAgent.executeReadyTasks(sessionId, { profile: "fast" });
  expect((await execute()).blockedTaskIds).toEqual([taskId]);
  const immutable = store
    .listEvents(sessionId)
    .find((e) => e.eventType === "TASK_UPDATED" && e.payload.status === "BLOCKED");
  expect(immutable).toBeDefined();
  expect((await send({ ...initial, action: "edit", version: original.version })).statusCode).toBe(
    409,
  );
  expect((await send(extra)).statusCode).toBe(200);
  expect(store.listTasks(sessionId)[0]!.status).toBe("BLOCKED");
  await multiAgent.retryTasks(sessionId, { taskId, execute: false });
  expect((await execute()).blockedTaskIds).toEqual([taskId]);
  expect(calls.at(-1)).toMatchObject([{ text: "original" }, { text: "try-second-only" }]);
  failing = false;
  await multiAgent.retryTasks(sessionId, { taskId, execute: false });
  expect((await execute()).completedTaskIds).toEqual([taskId]);
  expect(calls.at(-1)).toMatchObject([{ text: "original" }]);
  expect(store.listEvents(sessionId)).toContainEqual(immutable);
  expect(store.workflowInbox(sessionId).notes[1]!.receipts).toEqual([]);
});

it("[workflow.reuse] reuses only a pinned plan on the registered project head, once, with fresh approval", async () => {
  const { engine, store } = app.services;
  const source = await engine.createSession("demo");
  const p = graph();
  await engine.submitPlan(source.id, p);
  const planSeq = store.workflowInbox(source.id).planSeq;
  const ref = { sessionId: source.id, planSeq, requestId: randomUUID() };
  const create = async (data: object = ref, extra: object = {}) =>
    app.inject({ method: "POST", url: "/v1/sessions", payload: { reuseWorkflow: data, ...extra } });
  expect((await create(ref, { repoId: "demo" })).statusCode).toBe(400);
  expect((await create({ ...ref, planSeq: planSeq + 1 })).statusCode).toBe(409);
  expect((await create({ ...ref, sessionId: (await engine.createSession()).id })).statusCode).toBe(
    409,
  );
  await engine.resolveApproval(source.id, true, engine.store.currentPlanSeq(source.id));
  const taskId = p.tasks[1]!.id;
  const cmd = { taskId, sessionId: source.id, planSeq };
  expect(
    (await send({ ...cmd, action: "gate", held: true, version: 0, attempt: 0 })).statusCode,
  ).toBe(200);
  expect(
    (
      await send({
        ...cmd,
        action: "add",
        id: randomUUID(),
        audience: "coder",
        text: "do not transfer",
      })
    ).statusCode,
  ).toBe(200);
  await writeFile(join(source.worktreePath, "hello.txt"), "private fixture change\n");
  const before = engine.listSessions().length;
  const [r1, r2] = await Promise.all([create(), create()]);
  expect([r1.statusCode, r2.statusCode]).toEqual([201, 201]);
  const next = r1.json();
  expect(r2.json().id).toBe(next.id);
  expect(engine.listSessions()).toHaveLength(before + 1);
  expect(next).toMatchObject({
    repoId: "demo",
    workflowMode: "PLAN",
    status: "WAITING_APPROVAL",
    plan: { objective: p.objective },
  });
  expect(next.worktreePath).not.toBe(source.worktreePath);
  expect(await readFile(join(next.worktreePath, "hello.txt"), "utf8")).toBe("hello\n");
  expect(next.plan.tasks[1].id).not.toBe(taskId);
  expect(next.plan.tasks[0].dependencies).toEqual([next.plan.tasks[1].id]);
  expect(store.workflowInbox(next.id).notes).toEqual([]);
  expect(store.workflowInbox(next.id).gates.size).toBe(0);
  expect(store.listTasks(next.id).every((n) => n.attempt === 0 && n.status === "PENDING")).toBe(
    true,
  );
  expect((await create({ ...ref, sessionId: next.id })).statusCode).toBe(409);
  expect(store.getSession(source.id).workflowMode).toBe("ACT");
  await app.close();
  app = make();
  expect((await create()).json().id).toBe(next.id);
});

it("[workflow.forkreview] holds forks for a fresh review across restart and never drains prompts past a gate", async () => {
  const { engine, store, controls, multiAgent } = app.services;
  const { id } = await engine.createSession("demo");
  const plan = graph();
  await engine.submitPlan(id, plan);
  controls.enqueue(id, "queued work", "WEB");
  expect((await multiAgent.continueExecution(id)).dequeuedPrompts).toBe(0);
  expect(store.listTasks(id)).toHaveLength(2);
  const inbox = async () =>
    (await app.inject({ url: "/v1/workspace/tasks" }))
      .json()
      .tasks.find((row: { id: string }) => row.id === id);
  await expect(engine.resolveApproval(id, true, engine.store.currentPlanSeq(id))).rejects.toThrow(
    "佇列",
  );
  controls.clearQueue(id);
  await engine.resolveApproval(id, true, engine.store.currentPlanSeq(id));
  controls.enqueue(id, "after approval", "WEB");

  expect(await inbox()).toMatchObject({ step: "prepare", state: "PENDING" });
  const hold = {
    action: "gate" as const,
    sessionId: id,
    planSeq: store.workflowInbox(id).planSeq,
    taskId: plan.tasks[1]!.id,
    attempt: 0,
    held: true,
    version: 0,
  };
  expect((await send(hold)).statusCode).toBe(200);
  expect(await inbox()).toMatchObject({ step: null, state: "HELD" });
  expect((await multiAgent.continueExecution(id)).dequeuedPrompts).toBe(0);
  expect(controls.listQueue(id)).toHaveLength(1);
  const response = await app.inject({
    url: "/v1/sessions/" + id + "/fork",
    method: "POST",
    payload: {},
  });
  expect(response.statusCode).toBe(201);
  const copy = response.json();
  expect(copy).toMatchObject({ workflowMode: "PLAN", status: "WAITING_APPROVAL" });
  await app.close();
  app = make();
  const current = app.services;
  expect(current.store.listEvents(copy.id).some((e) => e.eventType === "PLAN_APPROVED")).toBe(
    false,
  );
  const dispatch = vi
    .spyOn(current.multiAgent, "executeReadyTasks")
    .mockRejectedValue(new Error("unapproved"));
  const runner = new ContinuousRunner(current.store, current.multiAgent, {
    intervalMs: 5000,
    onError: (e) => {
      throw e;
    },
  });
  await runner.tick();
  expect(dispatch).not.toHaveBeenCalled();
  expect(
    current.store.claimReadyTask(copy.id, current.store.getOrchestratorRunId(copy.id), 60000, true),
  ).toBeNull();
  await current.engine.resolveApproval(copy.id, true, current.engine.store.currentPlanSeq(copy.id));
  expect(
    current.store.claimReadyTask(copy.id, current.store.getOrchestratorRunId(copy.id), 60000)
      ?.title,
  ).toBe("prepare");
  expect(current.store.nextReadyTaskId(id)).toBeUndefined();
  expect(current.controls.listQueue(id)).toHaveLength(1);
});

it("rolls back the prompt receipt and new step together on a failed lease", async () => {
  const { engine, store, controls } = app.services;
  const { id } = await engine.createSession("demo");
  await engine.submitPlan(id, graph());
  await engine.resolveApproval(id, true, engine.store.currentPlanSeq(id));
  const run = store.getOrchestratorRunId(id);
  for (const title of ["prepare", "verify"]) {
    const task = store.claimReadyTask(id, run, 30000)!;
    expect(task.title).toBe(title);
    store.updateTask(task.id, id, "DONE", run);
  }
  const prompt = controls.enqueue(id, "additional check", "WEB");
  expect(() => store.claimReadyTask(id, randomUUID(), 30000, true)).toThrow();
  expect(controls.listQueue(id)).toEqual([prompt]);
  expect(store.listTasks(id)).toHaveLength(2);
  expect(store.listEvents(id).some((e) => e.eventType === "PROMPT_DEQUEUED")).toBe(false);
  expect(store.claimReadyTask(id, run, 30000, true)?.title).toBe("additional check");
  expect(controls.listQueue(id)).toHaveLength(0);
});
