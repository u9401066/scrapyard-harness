// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app.js";
import { OpenAICompatiblePlanningModel } from "../src/model/openai.js";
import { ContinuousRunner } from "../src/persistence/continuous-runner.js";
import { remapGeneration } from "../src/workflow/plan.js";
import { createPlan, FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

const part = { title: "First edit", verification: "Check first line" };
const final = { title: "Second edit", verification: "Check both lines" };
it("[gateway.decompose] expands before approval with a closed graph, local guidance and a bounded total", () => {
  const overlap = {
    ...final,
    title: "Edit first.ts and second.ts in order",
    milestones: [{ ...part, title: "Edit first.ts" }],
  };
  expect(() => remapGeneration({ ...createPlan(), tasks: [overlap] })).toThrow(/overlap/i);
  expect(() =>
    remapGeneration({
      ...createPlan(),
      tasks: [{ ...overlap, title: "Update other behavior in first.ts" }],
    }),
  ).not.toThrow();
  expect(() =>
    remapGeneration({ ...createPlan(), tasks: [{ ...final, title: overlap.title }] }),
  ).not.toThrow();
  const group = {
    id: "group",
    ...final,
    dependencies: ["prior"],
    milestones: [part, { ...part, title: "Middle edit" }],
    guidance: { audience: "coder", text: "Keep scope" },
  };
  const spec = {
    ...createPlan(),
    tasks: [{ ...final, dependencies: ["group"] }, group, { id: "prior", ...part }],
  };
  const { plan, guidance } = remapGeneration(spec);
  const [after, first, middle, end, prior] = plan.tasks;
  expect(plan.tasks).toHaveLength(5);
  expect(first).toMatchObject({ ...part, dependencies: [prior!.id] });
  expect(middle?.dependencies).toEqual([first!.id]);
  expect(end).toMatchObject({ ...final, dependencies: [middle!.id] });
  expect(after?.dependencies).toEqual([end!.id]);
  expect(guidance.map((g) => g.taskId)).toEqual([first!.id, middle!.id, end!.id]);
  for (const bad of [
    { dependencies: ["group"] },
    { dependencies: ["missing"] },
    { milestones: [] },
    { milestones: [{ ...part, id: "extra" }] },
    { milestones: [{ ...part, verification: "" }] },
    { milestones: Array(9).fill(part) },
  ])
    expect(() =>
      remapGeneration({ ...spec, tasks: [{ ...group, ...bad }, spec.tasks[2]] }),
    ).toThrow();
  expect(() =>
    remapGeneration({ ...spec, tasks: Array(51).fill({ ...final, milestones: [part] }) }),
  ).toThrow();
});

let fx: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
let model: FakeAgentModel;
function open() {
  return createApp(
    { ...fx.settings, executionProfile: "fast", maxRepairRounds: 0 },
    new FakePlanningModel(),
    model,
  );
}
beforeEach(async () => {
  fx = await fixtureWorkspace();
  model = new FakeAgentModel();
  app = open();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await app.close();
  await fx.cleanup();
});
function tick() {
  return new ContinuousRunner(app.services.store, app.services.multiAgent, {
    maxConcurrentSessions: 1,
    intervalMs: 5000,
    onError: (error) => {
      throw error;
    },
  }).tick();
}
async function setup(chain = true, sibling = false) {
  const { store, engine } = app.services;
  const s = await engine.createSession("demo");
  const plan = createPlan();
  if (chain) plan.tasks.push({ id: randomUUID(), ...final, dependencies: [plan.tasks[0]!.id] });
  if (sibling)
    plan.tasks.push({
      id: randomUUID(),
      title: "Additional edit",
      verification: "Review edit",
      dependencies: [plan.tasks[0]!.id],
    });
  await engine.submitPlan(s.id, plan);
  await engine.resolveApproval(s.id, true, store.currentPlanSeq(s.id));
  return s;
}
function nextEdit() {
  const step = model.step.bind(model);
  return vi.spyOn(model, "step").mockImplementation(async (...args) => {
    const result = await step(...args);
    if (args[0].role === "coder" && result.step.type === "final") {
      const patch =
        "diff --git a/hello.txt b/hello.txt\n--- a/hello.txt\n+++ b/hello.txt\n@@ -1,2 +1,3 @@\n hello\n scrapyard\n+next\n";
      result.step = { type: "final", content: patch, artifact: { patch } };
    }
    return result;
  });
}
it("[gateway.slices] rotates one slot by durable claim order across restart, pause and new arrivals", async () => {
  const a = await setup(),
    b = await setup(false);
  const states = (id: string) =>
    app.services.store
      .listTasks(id)
      .map((t) => t.status)
      .sort();
  await tick();
  expect(states(a.id)).toEqual(["DONE", "PENDING"]);
  expect(states(b.id)).toEqual(["PENDING"]);
  await app.close();
  app = open();
  const c = await setup(false);
  await tick();
  expect(states(b.id)).toEqual(["DONE"]);
  expect(states(c.id)).toEqual(["PENDING"]);
  app.services.controls.pause(a.id);
  await tick();
  expect(states(c.id)).toEqual(["DONE"]);
  expect(states(a.id)).toEqual(["DONE", "PENDING"]);
  app.services.controls.resume(a.id);
  const calls = nextEdit();
  await tick();
  await tick();
  expect(states(a.id)).toEqual(["DONE", "DONE"]);
  expect(calls.mock.calls.filter(([def]) => def.role === "coder")).toHaveLength(1);
  expect(await readFile(join(a.worktreePath, "hello.txt"), "utf8")).toBe(
    "hello\nscrapyard\nnext\n",
  );
  expect(app.services.store.listTasks(a.id).map((t) => t.attempt)).toEqual([1, 1]);
});
async function firstOnly(s: { id: string }) {
  const { store } = app.services;
  const children = store.getSession(s.id).plan!.tasks.slice(1);
  const gate = (held: boolean) => {
    for (const task of children) {
      const inbox = store.workflowInbox(s.id);
      store.setWorkflowGate(
        {
          action: "gate",
          taskId: task.id,
          sessionId: s.id,
          attempt: 0,
          version: inbox.gates.get(task.id)?.version ?? 0,
          held,
          planSeq: inbox.planSeq,
        },
        "WEB",
      );
    }
  };
  gate(true);
  await tick();
  gate(false);
  expect(store.listTasks(s.id).filter((t) => t.status === "DONE")).toHaveLength(1);
}
it("[gateway.boundary] leaves unexpected files untouched, blocks siblings and checks again before retry", async () => {
  const s = await setup(true, true);
  await firstOnly(s);
  const extra = join(s.worktreePath, "unexpected.txt");
  await writeFile(extra, "outside plan");
  await app.close();
  app = open();
  const { store, multiAgent, backend } = app.services;
  const calls = nextEdit();
  const head = await backend.headSha(s.worktreePath);
  await tick();
  const blocked = store.listTasks(s.id).find((t) => t.status === "BLOCKED");
  expect(store.nextReadyTaskId(s.id)).toBeUndefined();
  expect(blocked?.error).toMatch(/checkpoint/i);
  const board = await app.inject({
    method: "POST",
    url: "/v1/workspace/workflow",
    payload: { action: "read", sessionId: s.id },
  });
  expect(board.statusCode).toBe(200);
  expect(board.json().nodes.map((n: { checkpoint?: string }) => n.checkpoint)).toEqual([
    "committed",
    "drift",
    undefined,
  ]);
  expect(board.body).not.toContain(head);
  expect(board.body).not.toContain("unexpected.txt");
  expect(await readFile(extra, "utf8")).toBe("outside plan");
  expect(await backend.headSha(s.worktreePath)).toBe(head);
  store.resetBlockedTasks(s.id, blocked!.id);
  await tick();
  expect(store.listTasks(s.id).find((t) => t.status === "BLOCKED")?.id).toBe(blocked?.id);
  expect(calls).not.toHaveBeenCalled();
  await unlink(extra);
  await multiAgent.retryTasks(s.id, { taskId: blocked!.id, execute: false });
  await tick();
  expect(
    store
      .listTasks(s.id)
      .map((t) => t.status)
      .sort(),
  ).toEqual(["DONE", "DONE", "PENDING"]);
  expect(calls.mock.calls.filter(([def]) => def.role === "coder")).toHaveLength(1);
});
it("[gateway.rollback] failed edit keeps the last verified commit available for a precise retry", async () => {
  const s = await setup();
  const { backend, store, multiAgent } = app.services;
  await firstOnly(s);
  const head = await backend.headSha(s.worktreePath);
  await tick();
  expect(
    store
      .listTasks(s.id)
      .map((t) => t.status)
      .sort(),
  ).toEqual(["BLOCKED", "DONE"]);
  expect(await backend.headSha(s.worktreePath)).toBe(head);
  nextEdit();
  await multiAgent.retryTasks(s.id);
  expect(store.listTasks(s.id).map((t) => t.status)).toEqual(["DONE", "DONE"]);
});

it("[gateway.promotion] verifies the Harness² promotion without a synthetic commit, detecting worktree drift", async () => {
  const s = await setup();
  const { multiAgent, store, backend } = app.services;
  const head = await backend.headSha(s.worktreePath);
  const result = await multiAgent.executeReadyTasks(s.id, { profile: "harness2" }, "background");
  expect(result.completedTaskIds).toHaveLength(1);
  const previous = store.lastCompletedTask(s.id);
  expect(previous?.payload.verifiedHead).toBe(head);
  expect(previous?.payload.promotedTree).toMatch(/^[a-f0-9]{40,64}$/);
  const match = () =>
    backend.matchesPromotion(
      s.repoPath,
      s.worktreePath,
      s.id,
      head,
      String(previous?.payload.promotedTree),
    );
  expect(await match()).toBe(true);
  await writeFile(join(s.worktreePath, "hello.txt"), "outside edit\n");
  expect(await match()).toBe(false);
  const calls = nextEdit();
  await tick();
  expect(calls).not.toHaveBeenCalled();
  expect(store.listTasks(s.id).find((t) => t.status === "BLOCKED")?.error).toMatch(/checkpoint/i);
});

it("[gateway.approve] shows the complete milestone chain and shared notes before any ACT lease", async () => {
  await app.close();
  const group = {
    ...final,
    id: randomUUID(),
    milestones: [part],
    guidance: [{ audience: "coder", text: "Stay inside the fixture" }],
  };
  const input = { ...createPlan(), tasks: [group] };
  let posted = "";
  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    if (String(url).endsWith("/models")) return Response.json({ data: [{ id: "stub" }] });
    posted = String(options.body);
    return Response.json({ choices: [{ message: { content: JSON.stringify(input) } }] });
  });
  vi.stubGlobal("fetch", fetch);
  app = createApp(
    fx.settings,
    new OpenAICompatiblePlanningModel("http://127.0.0.1", "stub", "", 1),
    model,
  );
  const { engine, store } = app.services;
  const { id } = await engine.createSession("demo");
  const plan = await engine.generatePlan(id, "synthetic two-step plan");
  const content = JSON.parse(JSON.parse(posted).messages[1].content);
  expect(content.requiredJsonSchema.properties.tasks.items.properties.milestones).toMatchObject({
    maxItems: 8,
    items: { required: ["title", "verification"] },
  });
  expect(plan.tasks).toHaveLength(2);
  const inbox = store.workflowInbox(id);
  expect(inbox.notes.map((n) => n.taskId)).toEqual(plan.tasks.map((t) => t.id));
  expect(store.getSession(id).status).toBe("WAITING_APPROVAL");
  await tick();
  expect(store.listTasks(id).map((t) => t.attempt)).toEqual([0, 0]);
  await engine.submitPlan(id, createPlan());
  await expect(engine.resolveApproval(id, true, inbox.planSeq)).rejects.toThrow();
  await tick();
  expect(store.listTasks(id)[0]?.attempt).toBe(0);
});

it("[gateway.goal.boundary] checks an approved plan receipt before starting a dependent goal", async () => {
  const session = await setup(false);
  const { store, goals } = app.services;
  const [root] = store.listTasks(session.id);
  if (!goals || !root) throw Error("Missing task or goal plugin");
  const goal = randomUUID();
  goals.setGoals(session.id, {
    syncTasks: true,
    goals: [
      {
        id: goal,
        title: final.title,
        priority: "normal",
        acceptanceCriteria: [final.verification],
        verifierAgent: "verifier",
        dependsOn: [root.id],
      },
    ],
  });
  await tick();
  expect(store.nextReadyTaskId(session.id)).toBe(goal);
  await writeFile(join(session.worktreePath, "hello.txt"), "external edit\n");
  const calls = nextEdit();
  await tick();
  expect(calls).not.toHaveBeenCalled();
  expect(store.listTasks(session.id).find((t) => t.id === goal)?.status).toBe("BLOCKED");
  expect(await readFile(join(session.worktreePath, "hello.txt"), "utf8")).toBe("external edit\n");
});
