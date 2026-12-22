// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type { GoalRevisionOp, SubGoalInput } from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { WorkflowConflictError } from "../src/errors.js";
import { createServices } from "../src/services.js";
import { createPlan, FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
let services: ReturnType<typeof createServices>;
let id: string;
const open = () => createServices(fixture.settings, new FakePlanningModel(), new FakeAgentModel());
beforeEach(async () => {
  fixture = await fixtureWorkspace();
  services = open();
  id = (await services.engine.createSession("demo")).id;
});
afterEach(async () => {
  services.store.close();
  await fixture.cleanup();
});

function goal(key: string = randomUUID(), dependsOn: string[] = []) {
  return {
    id: key,
    title: "Check fixture",
    acceptanceCriteria: ["checks pass"],
    priority: "normal",
    verifierAgent: "verifier",
    dependsOn,
  } satisfies SubGoalInput;
}
function goals() {
  if (!services.goals) throw new Error("Goal mode is required");
  return services.goals;
}
function add(items: SubGoalInput[], syncTasks = true) {
  return goals().setGoals(id, { goals: items, syncTasks });
}
function revise(operations: GoalRevisionOp[], syncTasks = true) {
  return goals().reviseGoals(id, { operations, reason: "test", authoredBy: "user", syncTasks });
}
function snapshot() {
  return {
    events: services.store.listEvents(id),
    goals: services.store.listGoals(id),
    tasks: services.store.listTasks(id),
  };
}
async function approve() {
  await services.engine.submitPlan(id, createPlan());
  await services.engine.resolveApproval(id, true, services.store.currentPlanSeq(id));
}
function completeNext() {
  const run = services.store.getOrchestratorRunId(id);
  const task = services.store.claimReadyTask(id, run, 60_000);
  if (!task) throw new Error("Expected a ready task");
  services.store.updateTask(task.id, id, "DONE", run);
  return task.id;
}

it("[goal.graph] rejects missing, repeated, cyclic and self dependencies without partial writes", () => {
  const a = randomUUID(),
    b = randomUUID(),
    before = snapshot();
  for (const sync of [true, false]) {
    for (const batch of [
      [goal(a, [a])],
      [goal(a, [b])],
      [goal(a, [b, b]), goal(b)],
      [goal(a, [b]), goal(b, [a])],
      [goal(a), goal(a)],
    ]) {
      expect(() => add(batch, sync)).toThrow(WorkflowConflictError);
      expect(snapshot()).toEqual(before);
    }
  }
});

it("[goal.identity] rejects goal and task IDs from other sessions, including on replacement", async () => {
  const other = (await services.engine.createSession("demo")).id;
  const remote = goal(),
    local = goal();
  goals().setGoals(other, { goals: [remote], syncTasks: false });
  await services.engine.submitPlan(other, createPlan());
  const [task] = services.store.listTasks(other);
  if (!task) throw new Error("Missing remote task");
  add([local]);
  const before = snapshot();
  for (const foreign of [remote.id, task.id]) {
    expect(() => add([goal(foreign)], false)).toThrow(WorkflowConflictError);
    expect(() => add([goal(randomUUID(), [foreign])])).toThrow(WorkflowConflictError);
    expect(() =>
      revise([{ op: "supersede", goalId: local.id, reason: "test", replacement: goal(foreign) }]),
    ).toThrow(WorkflowConflictError);
    expect(snapshot()).toEqual(before);
  }
  expect(services.store.getGoal(other, remote.id)).toMatchObject({ revision: 1, status: "ACTIVE" });
});

it("[goal.scope] preserves plan dependencies and earlier goals under colliding or invalid revisions", async () => {
  const parent = randomUUID(),
    child = randomUUID();
  const plan = createPlan();
  plan.tasks = [
    { id: parent, title: "Prepare", verification: "ready" },
    { id: child, title: "Verify", verification: "passed", dependencies: [parent] },
  ];
  await services.engine.submitPlan(id, plan);
  await services.engine.resolveApproval(id, true, services.store.currentPlanSeq(id));
  const item = goal(randomUUID(), [child]);
  add([item]);
  const before = snapshot();
  for (const conflict of [item.id, child]) {
    expect(() =>
      revise([
        { op: "refine", goalId: item.id, title: "must roll back" },
        { op: "add", goal: goal(conflict) },
      ]),
    ).toThrow(WorkflowConflictError);
    expect(snapshot()).toEqual(before);
  }
  expect(() =>
    revise([
      { op: "refine", goalId: item.id, title: "must roll back" },
      { op: "add", goal: goal(randomUUID(), [randomUUID()]) },
    ]),
  ).toThrow(WorkflowConflictError);
  expect(snapshot()).toEqual(before);
  expect(services.store.nextReadyTaskId(id)).toBe(parent);
  services.store.database
    .prepare("UPDATE tasks SET artifact_json = json_set(artifact_json, '$.receipt', 1) WHERE id=?")
    .run(item.id);
  revise([{ op: "refine", goalId: item.id, title: "Updated", acceptanceCriteria: ["revised"] }]);
  expect(services.store.listTasks(id).find((t) => t.id === item.id)).toMatchObject({
    title: "Updated",
    dependencies: [child],
    artifact: { receipt: 1, goalId: item.id, verification: "revised" },
  });
});

it("[goal.drafts] keeps unsynced goals out of other batches and checks forward edges on explicit sync", () => {
  const first = goal(),
    second = goal(randomUUID(), [first.id]),
    third = goal();
  add([second, first], false);
  add([third]);
  expect(services.store.listTasks(id).map((t) => t.id)).toEqual([third.id]);
  const before = snapshot();
  expect(() => revise([{ op: "refine", goalId: second.id, priority: "high" }])).toThrow(
    WorkflowConflictError,
  );
  expect(snapshot()).toEqual(before);
  revise([second, first].map((item) => ({ op: "refine", goalId: item.id, priority: "high" })));
  expect(services.store.listTasks(id).find((t) => t.id === second.id)?.dependencies).toEqual([
    first.id,
  ]);
});

it("[goal.lineage] keeps live prerequisites and refuses to retire them under dependents", () => {
  const first = goal(),
    second = goal(randomUUID(), [first.id]);
  add([first, second]);
  const before = snapshot();
  expect(() =>
    revise([{ op: "supersede", goalId: first.id, reason: "test", replacement: goal() }]),
  ).toThrow(WorkflowConflictError);
  expect(snapshot()).toEqual(before);
  expect(() =>
    revise([{ op: "supersede", goalId: second.id, reason: "test", replacement: goal(second.id) }]),
  ).toThrow(WorkflowConflictError);
  expect(snapshot()).toEqual(before);
  // Retiring the full branch is valid and preserves its history.
  revise([first, second].map((item) => ({ op: "supersede", goalId: item.id, reason: "done" })));
  expect(services.store.listTasks(id).map((task) => task.status)).toEqual(["BLOCKED", "BLOCKED"]);
  expect(services.store.listTasks(id).find((task) => task.id === second.id)?.dependencies).toEqual([
    first.id,
  ]);
});

it("[goal.mixed] refuses a cycle closed by a previously persisted task dependency", () => {
  const a = goal(),
    b = goal(randomUUID(), [a.id]);
  add([a, b]);
  // A prior revision may have left an edge only in the task mirror.
  services.store.database.prepare("DELETE FROM task_dependencies WHERE task_id=?").run(b.id);
  services.store.database
    .prepare("INSERT INTO task_dependencies(task_id,depends_on) VALUES (?,?)")
    .run(a.id, b.id);
  const before = snapshot();
  expect(() => revise([{ op: "refine", goalId: b.id, priority: "high" }])).toThrow(
    WorkflowConflictError,
  );
  expect(snapshot()).toEqual(before);
});

it("[goal.resume] follows an approved task and goal graph across restart without re-running completed nodes", async () => {
  await approve();
  const [task] = services.store.listTasks(id);
  if (!task) throw new Error("Missing planned task");
  const first = goal(randomUUID(), [task.id]),
    second = goal(randomUUID(), [first.id]);
  add([second, first]);
  const target = { sessionId: id, taskId: first.id, planSeq: services.store.currentPlanSeq(id) };
  const gate = { ...target, action: "gate" as const, attempt: 0 };
  services.store.setWorkflowGate({ ...gate, held: true, version: 0 }, "WEB");
  services.store.changeGuidance(
    { ...target, action: "add", id: randomUUID(), audience: "coder", text: "Check prerequisites" },
    "VSCODE",
  );
  revise([{ op: "refine", goalId: first.id, priority: "critical" }]);
  expect(completeNext()).toBe(task.id);
  services.store.close();
  services = open();
  const inbox = services.store.workflowInbox(id);
  const hold = inbox.gates.get(first.id);
  if (!hold?.held) throw new Error("Missing durable workflow hold");
  expect(inbox.notes).toMatchObject([
    { taskId: first.id, audience: "coder", text: "Check prerequisites" },
  ]);
  expect(services.store.nextReadyTaskId(id)).toBeUndefined();
  services.store.setWorkflowGate({ ...gate, held: false, version: hold.version }, "WEB");
  expect(completeNext()).toBe(first.id);
  const receipt = services.store.listTasks(id).find((t) => t.id === first.id);
  revise([{ op: "refine", goalId: first.id, title: "Additional acceptance criteria" }]);
  expect(services.store.listTasks(id).find((t) => t.id === first.id)).toEqual(receipt);
  expect(completeNext()).toBe(second.id);
  expect(services.store.nextReadyTaskId(id)).toBeUndefined();
});

it("[goal.retired] never revives a superseded goal on retry or lets it strand an authorized follow-up", async () => {
  await approve();
  completeNext();
  const retired = goal();
  add([retired]);
  revise([{ op: "supersede", goalId: retired.id, reason: "No longer needed" }]);
  const { store } = services;
  expect(store.resetBlockedTasks(id)).toEqual([]);
  expect(store.resetBlockedTasks(id, retired.id)).toEqual([]);
  expect(store.nextReadyTaskId(id)).toBeUndefined();
  store.enqueuePrompt(id, "WEB", "next requested check");
  expect(store.hasDispatchableWork(store.getSession(id))).toBe(true);
  const next = store.claimReadyTask(id, store.getOrchestratorRunId(id), 60_000, true);
  expect(next?.title).toBe("next requested check");
  expect(store.listTasks(id).find((t) => t.id === retired.id)).toMatchObject({
    status: "BLOCKED",
    attempt: 0,
  });
});
