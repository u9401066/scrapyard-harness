// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { planSpecSchema } from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app.js";
import { OpenAICompatiblePlanningModel } from "../src/model/openai.js";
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
    "http://fixture.invalid",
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
  await engine.resolveApproval(id, true);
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
  await engine.resolveApproval(sessionId, true);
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
  await app.services.engine.resolveApproval(sessionId, true);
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
  Object.assign(input.tasks[0]!, { guidance: { audience: "verifier", text: "Check coverage" } });
  const planner = new OpenAICompatiblePlanningModel("http://fixture.invalid", "stub", "", 1);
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
