// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  recipeBookSchema,
  reviseGoalsRequestSchema,
  setGoalsRequestSchema,
} from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app.js";
import type { AgentModel } from "../src/model/types.js";
import { ContinuousRunner } from "../src/persistence/continuous-runner.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
const fallback = new FakeAgentModel();
let respond: AgentModel["step"];
const make = () =>
  createApp({ ...fixture.settings, executionProfile: "thorough" }, new FakePlanningModel(), {
    modelId: "offline",
    step: (...args) => respond(...args),
  });

beforeEach(async () => {
  fixture = await fixtureWorkspace();
  respond = fallback.step.bind(fallback);
  app = make();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await app.close();
  await fixture.cleanup();
});

async function setup(verifierAgent = "verifier") {
  const { engine, goals, store } = app.services;
  const session = await engine.createSession("demo");
  if (!goals) throw new Error("Missing goal-mode fixture");
  const [goal] = goals.setGoals(
    session.id,
    setGoalsRequestSchema.parse({
      syncTasks: false,
      goals: [{ title: "Check greeting", verifierAgent }],
    }),
  );
  if (!goal) throw new Error("Missing synthetic goal");
  return { session, goal, goals, store, verify: () => goals.verifySubGoals(session.id) };
}

it("[gateway.goal.readonly] an installed or project verifier can only inspect its goal and cannot recursively dispatch", async () => {
  for (const name of ["verifier", "audit-reader"]) {
    const { session, verify, store } = await setup(name);
    if (name === "audit-reader") {
      const dir = path.join(session.worktreePath, ".scrapyard", "agents");
      await mkdir(dir, { recursive: true });
      await writeFile(
        path.join(dir, "audit.md"),
        [
          "---",
          "name: audit-reader",
          "role: verifier",
          "description: Test project role",
          "toolGroups: [search, filesystem, shell, git]",
          "toolNames: [filesystem.read_file, goals.inspect, goals.verify_subgoal, goals.propose_options, goals.propose_revision, code_hygiene, terminal.exec, terminal.session, apply_patch, git.commit]",
          "modelRoute: verifier",
          "maxParallel: 1",
          "bestOfN: 1",
          "---",
          "Review evidence only.",
          "",
        ].join("\n"),
      );
    }
    const checked = vi.spyOn(app.services.codeHygiene, "run");
    const terminal = app.services.smartTerminal;
    if (!terminal) throw new Error("Missing terminal fixture");
    const exec = vi.spyOn(terminal, "exec");
    const calls = [
      { name: "goals.verify_subgoal", group: "search", arguments: {} },
      { name: "terminal.exec", group: "shell", arguments: {} },
      { name: "code_hygiene", group: "shell", arguments: {} },
      { name: "code_hygiene", group: "shell", arguments: { action: "fix_modified" } },
      { name: "code_hygiene", group: "shell", arguments: { action: "check_only" } },
    ] as const;
    let count = 0;
    let visible: string[] = [];
    let checkSchema = "";
    let results: boolean[] = [];
    respond = async (d, t, tools) => {
      visible = tools.map((tool) => tool.name);
      checkSchema = JSON.stringify(tools.find((tool) => tool.name === "code_hygiene")?.inputSchema);
      const call = calls[count++];
      if (call)
        return {
          step: { type: "tool", call: { id: randomUUID(), ...call } },
          promptTokens: 1,
          completionTokens: 1,
          cachedTokens: 0,
        };
      results = t.observations.map((o) => o.ok);
      return fallback.step(d, t, tools);
    };
    const [result] = await verify();
    expect(result?.approved).toBe(true);
    expect(visible).toEqual(
      expect.arrayContaining(["goals.inspect", "filesystem.read_file", "code_hygiene"]),
    );
    for (const denied of [
      "goals.verify_subgoal",
      "goals.propose_options",
      "goals.propose_revision",
      "terminal.exec",
      "terminal.session",
      "apply_patch",
      "git.commit",
    ])
      expect(visible).not.toContain(denied);
    expect(checkSchema).toContain("check_only");
    expect(checkSchema).not.toContain("fix_modified");
    expect(results).toEqual([false, false, false, false, true]);
    expect(checked).toHaveBeenCalledTimes(1);
    expect(store.listAgentRuns(session.id).filter((r) => r.role === "verifier")).toHaveLength(1);
    expect(exec).not.toHaveBeenCalled();
    checked.mockRestore();
    exec.mockRestore();
  }
});

it("[gateway.goal.heartbeat] renews the verifier lease across a long model call then releases the timer", async () => {
  const { session, store, verify } = await setup();
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  const renew = vi.spyOn(store, "renewAgentRunLease");
  let alive = false;
  respond = async (d, t, tools) => {
    await vi.advanceTimersByTimeAsync(85_000);
    alive = store.listExpiredAgentRuns().every((r) => r.id !== t.agentRunId);
    return fallback.step(d, t, tools);
  };
  const [result] = await verify();
  expect(alive).toBe(true);
  expect(result?.approved).toBe(true);
  expect(store.listAgentRuns(session.id).find((r) => r.role === "verifier")?.status).toBe(
    "completed",
  );
  const count = renew.mock.calls.length;
  expect(count).toBeGreaterThan(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(renew).toHaveBeenCalledTimes(count);
});

it("[gateway.goal.expired] a late response cannot complete or revive an expired or recovered verifier", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const recover of [false, true]) {
    const { session, goal, store, verify } = await setup();
    respond = async (d, t, tools) => {
      store.database
        .prepare("UPDATE agent_runs SET lease_expires_at=? WHERE id=?")
        .run(Date.now() - Number(recover), t.agentRunId);
      if (recover) store.recoverExpiredAgentRun(t.agentRunId);
      return fallback.step(d, t, tools);
    };
    const [result] = await verify();
    expect(result?.approved).toBe(false);
    expect(store.getGoal(session.id, goal.id).status).toBe("ACTIVE");
    expect(store.listAgentRuns(session.id).find((r) => r.role === "verifier")?.status).toBe(
      "failed",
    );
    const types = store.listEvents(session.id).map((e) => e.eventType);
    expect(types).not.toContain("GOAL_VERIFIED");
    expect(types.filter((t) => t === "AGENT_RECOVERED")).toHaveLength(1);
  }
});

it("[gateway.goal.stale] a response for an earlier goal revision cannot overwrite a refinement or supersession", async () => {
  for (const op of ["refine", "supersede"]) {
    const { session, goal, goals, store, verify } = await setup();
    respond = async (d, t, tools) => {
      goals.reviseGoals(
        session.id,
        reviseGoalsRequestSchema.parse({
          syncTasks: false,
          reason: "Changed while verifying",
          operations: [
            op === "refine"
              ? { op, goalId: goal.id, title: "New target" }
              : { op, goalId: goal.id, reason: "Retired" },
          ],
        }),
      );
      return fallback.step(d, t, tools);
    };
    const [result] = await verify();
    expect(result).toMatchObject({ approved: false, staleGoal: true });
    const current = store.getGoal(session.id, goal.id);
    expect(current.status).toBe(op === "refine" ? "ACTIVE" : "SUPERSEDED");
    if (op === "refine") expect(current.title).toBe("New target");
    const types = store.listEvents(session.id).map((e) => e.eventType);
    expect(types).toContain("GOAL_VERIFICATION_BLOCKED");
    expect(types).not.toContain("GOAL_VERIFIED");
  }
  const { session, goal, store, verify } = await setup();
  respond = async () => ({
    step: {
      type: "final",
      content: "Changed scope",
      artifact: { staleGoal: true, approved: true },
    },
    promptTokens: 1,
    completionTokens: 1,
    cachedTokens: 0,
  });
  expect((await verify())[0]).toMatchObject({ approved: false, staleGoal: true });
  expect(store.getGoal(session.id, goal.id).status).toBe("ACTIVE");
  expect(store.listEvents(session.id).some((e) => e.eventType === "GOAL_VERIFIED")).toBe(false);
});

it("[gateway.goal.approval] a composed agent survives two restarts without dispatch before approval", async () => {
  const post = async (url: string, payload: object) => {
    const response = await app.inject({ method: "POST", url, payload });
    expect(response.statusCode).toBe(200);
    return response.json();
  };
  const board = (payload: object) => post("/v1/workspace/projects/work", payload);
  const projectId = randomUUID(),
    id = randomUUID(),
    sha = await app.services.backend.headSha(fixture.repoPath);
  await board({ action: "project", name: "One", id: projectId, repoIds: ["demo"] });
  await board({
    action: "create",
    projectId,
    id,
    objective: "Change greeting",
    acceptance: "Greeting is current",
    members: [{ repoId: "demo", base: "head", sha }],
  });
  const started = await board({ action: "start", id, repoId: "demo", approved: true });
  const sessionId: string = started.items[0].members[0].sessionId;
  await vi.waitFor(() =>
    expect(app.services.store.getSession(sessionId).status).toBe("WAITING_APPROVAL"),
  );
  const dir = path.join(
    app.services.store.getSession(sessionId).worktreePath,
    ".scrapyard",
    "agents",
  );
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "coder.md"),
    [
      "---",
      "name: coder",
      "role: coder",
      "description: Project coder",
      "toolGroups: [filesystem, search, git, shell]",
      "toolNames: [filesystem.read_file, code_search.search, git.status, apply_patch, terminal.exec]",
      "modelRoute: project-coder",
      "maxParallel: 1",
      "bestOfN: 1",
      "---",
      "Project role.",
      "",
    ].join("\n"),
  );
  const recipe = async (body: object) =>
    recipeBookSchema.parse(await post("/v1/workspace/recipes", { ...body, sessionId }));
  const current = await recipe({ action: "list" });
  const conditions = [{ plugin: "scrapyard-code-search", role: "coder", intent: "debug" }];
  const disabled = ["scrapyard-smart-terminal"];
  const saved = await recipe({
    action: "save",
    revision: current.revision,
    title: "One",
    spec: { ...current.current, conditions, disabled, strategy: "adaptive" },
  });
  await recipe({
    action: "compose",
    approved: true,
    id: saved.items[0]?.id,
    execution: { profile: "fast", strong: false },
    revision: saved.revision,
  });
  const calls: { role: string; route: string; tools: string[] }[] = [];
  respond = async (d, t, tools) => {
    calls.push({ role: d.role, route: d.modelRoute, tools: tools.map((tool) => tool.name) });
    return fallback.step(d, t, tools);
  };
  const restart = async () => {
    await app.close();
    app = make();
    const errors: unknown[] = [];
    const runner = new ContinuousRunner(app.services.store, app.services.multiAgent, {
      intervalMs: 1500,
      onError: (e) => errors.push(e),
    });
    await runner.tick();
    await runner.stop();
    expect(errors).toEqual([]);
  };
  await restart();
  expect(calls).toEqual([]);
  const check = await recipe({ action: "list" });
  expect(check.current).toMatchObject({ conditions, disabled, strategy: "adaptive" });
  expect(check.execution?.current.profile).toBe("fast");
  await app.services.engine.resolveApproval(
    sessionId,
    true,
    app.services.store.currentPlanSeq(sessionId),
  );
  await restart();
  expect(calls.map((c) => c.role)).toContain("verifier");
  expect(calls.map((c) => c.role)).not.toContain("explorer");
  const coder = calls.find((c) => c.role === "coder");
  expect(coder?.route).toBe("project-coder");
  expect(coder?.tools).not.toContain("code_search.search");
  expect(coder?.tools).not.toContain("terminal.exec");
  expect(app.services.store.listTasks(sessionId).map((t) => t.status)).toEqual(["DONE"]);
});

it("[gateway.goal.atomic] a failed evidence write rolls back verification and its completion", async () => {
  const { session, goal, store, verify } = await setup();
  store.database.exec(`CREATE TRIGGER fail_verification BEFORE INSERT ON events
    WHEN NEW.event_type='GOAL_VERIFIED' BEGIN SELECT RAISE(ABORT,'offline fault'); END`);
  const [result] = await verify();
  expect(result?.approved).toBe(false);
  expect(store.getGoal(session.id, goal.id).status).toBe("ACTIVE");
  expect(store.listAgentRuns(session.id).find((r) => r.role === "verifier")?.status).toBe("failed");
  expect(store.listEvents(session.id).some((e) => e.eventType === "GOAL_VERIFIED")).toBe(false);
  store.database.exec("DROP TRIGGER fail_verification");
  expect((await verify())[0]?.approved).toBe(true);
  expect(store.listEvents(session.id).filter((e) => e.eventType === "GOAL_VERIFIED")).toHaveLength(
    1,
  );
});

it("[gateway.goal.interrupt] a failed heartbeat cancels inference and rejects a late completion", async () => {
  const { session, goal, store, verify } = await setup();
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  const renew = vi.spyOn(store, "renewAgentRunLease").mockImplementationOnce(() => {
    throw new Error("synthetic heartbeat fault");
  });
  let aborted = false;
  respond = async (d, t, tools, signal) => {
    await vi.advanceTimersByTimeAsync(45_000);
    aborted = signal?.aborted === true;
    return fallback.step(d, t, tools);
  };
  const [result] = await verify();
  expect(aborted).toBe(true);
  expect(renew).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ approved: false, reason: "renewal-failed" });
  expect(store.getGoal(session.id, goal.id).status).toBe("ACTIVE");
  expect(
    store.listEvents(session.id).find((e) => e.eventType === "GOAL_VERIFICATION_BLOCKED")?.payload
      .reason,
  ).toBe("renewal-failed");
});
