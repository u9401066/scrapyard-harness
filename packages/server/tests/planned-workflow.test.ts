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
