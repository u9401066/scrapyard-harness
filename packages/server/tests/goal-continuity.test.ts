// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { backup } from "node:sqlite";
import {
  type GoalRevisionOp,
  proposeGoalOptionsInputSchema,
  setGoalsRequestSchema,
} from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
let id: string;
let owner: string;
const open = (databasePath?: string) =>
  createApp(
    { ...fixture.settings, ...(databasePath ? { databasePath } : {}) },
    new FakePlanningModel(),
    new FakeAgentModel(),
  );
beforeEach(async () => {
  fixture = await fixtureWorkspace();
  app = open();
  await app.ready();
  id = (await app.services.engine.createSession("demo")).id;
  owner = app.services.store.getOrchestratorRunId(id);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  await fixture.cleanup();
});
const proposal = (op?: GoalRevisionOp) =>
  proposeGoalOptionsInputSchema.parse({
    title: "Choose a threshold",
    waitForSelection: true,
    timeoutMs: 60_000,
    autoSelectRecommendedOnTimeout: true,
    groups: [
      {
        id: "g",
        title: "Threshold",
        selectionMode: "single",
        required: true,
        options: [
          {
            id: "o",
            label: "bounded",
            recommended: true,
            operations: [op ?? { op: "add", goal: { title: "Boundary test" } }],
          },
        ],
      },
    ],
  });
function goalService() {
  if (!app.services.goals) throw new Error("Goal plugin missing");
  return app.services.goals;
}
function offer(input = proposal(), signal?: AbortSignal) {
  return goalService().proposeOptionSet(id, owner, "planner", input, signal ? { signal } : {});
}
function advance(ms: number) {
  const next = Date.now() + ms;
  vi.spyOn(Date, "now").mockReturnValue(next);
}
async function restart(ms: number) {
  const db = join(fixture.root, `${randomUUID()}.sqlite`);
  await backup(app.services.store.database, db);
  await app.close();
  advance(ms);
  app = open(db);
  await app.ready();
}
it("[gateway.goal.deadline] resumes only an opted-in clock after a crash and resolves exactly once", async () => {
  const waiting = offer();
  await offer({ ...proposal(), waitForSelection: false });
  const manual = offer({ ...proposal(), autoSelectRecommendedOnTimeout: false });
  await restart(30_000);
  expect(app.services.store.listGoals(id)).toHaveLength(0);
  await restart(31_000);
  expect(app.services.store.listGoals(id)).toHaveLength(1);
  expect(app.services.store.listGoalOptionSets(id, true)).toHaveLength(2);
  expect(app.services.store.listTasks(id)).toHaveLength(1);
  await restart(86_400_000);
  expect(
    app.services.store.listEvents(id).filter((e) => e.eventType === "GOAL_OPTIONS_APPLIED"),
  ).toHaveLength(1);
  expect(app.services.store.listGoals(id)).toHaveLength(1);
  expect((await waiting).applied).toBe(false);
  expect((await manual).applied).toBe(false);
});
it("[gateway.goal.guard] keeps changed authority, paused sessions and scope replacements for a human", async () => {
  const [goal] = goalService().setGoals(
    id,
    setGoalsRequestSchema.parse({ goals: [{ title: "Original" }] }),
  );
  if (!goal) throw Error("goal");
  const input = proposal({ op: "supersede", goalId: goal.id, reason: "different scope" });
  const waiting = offer(input);
  await restart(61_000);
  expect(app.services.store.listGoals(id)[0]?.status).toBe("ACTIVE");
  expect(app.services.store.listGoalOptionSets(id, true)).toHaveLength(1);
  const paused = offer();
  app.services.store.appendEvent(id, owner, "SESSION_PAUSED", {});
  await restart(61_000);
  expect(app.services.store.listGoals(id)).toHaveLength(1);
  expect(app.services.store.listGoalOptionSets(id, true)).toHaveLength(2);
  expect(
    app.services.store.listEvents(id).filter((e) => e.eventType === "GOAL_OPTIONS_DEFERRED"),
  ).toHaveLength(2);
  app.services.store.appendEvent(id, owner, "SESSION_RESUMED", {});
  const stale = offer();
  await app.services.engine.generatePlan(id, "review plan");
  await restart(61_000);
  expect(app.services.store.getSession(id).status).toBe("WAITING_APPROVAL");
  expect(app.services.store.listGoals(id)).toHaveLength(1);
  expect(app.services.store.listGoalOptionSets(id, true)).toHaveLength(3);
  await Promise.all([waiting, paused, stale]);
});
it("[gateway.goal.abort] notices pre-aborted and cancelled waits and never revives them after restart", async () => {
  await expect(offer(proposal(), AbortSignal.abort())).rejects.toThrow("cancelled");
  expect(app.services.store.listGoalOptionSets(id)).toEqual([]);
  const controller = new AbortController();
  const pending = offer(proposal(), controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow("cancelled");
  await restart(61_000);
  expect(app.services.store.listGoals(id)).toEqual([]);
  expect(app.services.store.listGoalOptionSets(id, true)).toHaveLength(1);
});
it("[gateway.goal.choice] leaves a required choice without a unique recommendation open", async () => {
  const input = proposal();
  input.timeoutMs = 25;
  const group = input.groups[0],
    first = group?.options[0];
  if (!group || !first) throw new Error("Missing options");
  first.recommended = false;
  expect((await offer(input)).applied).toBe(false);
  expect(app.services.store.listGoals(id)).toEqual([]);
  first.recommended = true;
  group.options.push({ ...first, id: "alt" });
  expect((await offer(input)).applied).toBe(false);
  expect(app.services.store.listGoals(id)).toEqual([]);
});
it("[gateway.goal.batch] rolls back partial operations and emits nothing before the commit", async () => {
  const { store } = app.services;
  const item = (await offer({ ...proposal(), waitForSelection: false })).optionSet;
  const seen: string[] = [];
  const off = store.subscribe(id, (e) => seen.push(e.eventType));
  const fail = vi.spyOn(store, "upsertGoalOptionSet").mockImplementationOnce(() => {
    throw Error("interrupted");
  });
  expect(() =>
    goalService().applyOptionSet(id, item.id, {
      selections: { g: ["o"] },
      customNotes: {},
      extraGoals: [],
      syncTasks: true,
    }),
  ).toThrow("interrupted");
  fail.mockRestore();
  expect(store.listGoals(id)).toEqual([]);
  expect(store.listTasks(id)).toEqual([]);
  expect(store.listGoalOptionSets(id, true)).toHaveLength(1);
  expect(seen).toEqual([]);
  off();
});

it("[gateway.goal.catalog] the workbench shows usable project specialists without exposing private definition data", async () => {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const dir = join(app.services.store.getSession(id).worktreePath, ".scrapyard", "agents");
  await mkdir(dir, { recursive: true });
  const file = join(dir, "project.md");
  await writeFile(
    file,
    [
      "---",
      "name: project-check",
      "role: verifier",
      "description: local specialty",
      "toolGroups: [git]",
      "toolNames: [git.diff]",
      "modelRoute: verifier",
      "---",
      "hidden-synthetic-guidance",
    ].join("\n"),
  );
  const query = async () => app.inject({ url: `/v1/sessions/${id}/workbench` });
  const res = await query();
  expect(res.statusCode).toBe(200);
  expect(res.json().goalVerifiers).toEqual(
    expect.arrayContaining(["verifier", "test-verifier", "security-verifier", "project-check"]),
  );
  expect(res.json().goalVerifiers).not.toContain("reviewer");
  expect(res.body).not.toContain("hidden-synthetic-guidance");
  await writeFile(file, "invalid definition");
  const unavailable = await query();
  expect(unavailable.statusCode).toBe(200);
  expect(unavailable.json().goalVerifiers).toEqual([]);
  expect(unavailable.json().controls.paused).toBe(false);
});

it("[gateway.goal.race] preserves a manual decision and defers an invalid recovered reference without blocking startup", async () => {
  const waiting = offer();
  const [item] = goalService().listOptionSets(id, true);
  if (!item) throw new Error("Missing option set");
  goalService().dismissOptionSet(id, item.id);
  expect((await waiting).optionSet.status).toBe("dismissed");
  const invalid = offer(proposal({ op: "refine", goalId: randomUUID(), title: "missing target" }));
  await restart(61_000);
  await invalid;
  expect(app.services.store.listGoals(id)).toEqual([]);
  expect(
    app.services.store
      .listGoalOptionSets(id)
      .map((s) => s.status)
      .sort(),
  ).toEqual(["dismissed", "open"]);
  expect(
    app.services.store.listEvents(id).filter((e) => e.eventType === "GOAL_OPTIONS_DEFERRED"),
  ).toHaveLength(1);
  expect(
    app.services.store.database.prepare("SELECT count(*) AS n FROM goal_option_deadlines").get()?.n,
  ).toBe(0);
});
