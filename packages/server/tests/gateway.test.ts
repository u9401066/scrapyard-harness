// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { backup } from "node:sqlite";
import { Command } from "commander";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readSymbol } from "../src/code-search/read-symbol.js";
import { createApp } from "../src/http/app.js";
import { ContinuousRunner } from "../src/persistence/continuous-runner.js";
import { gatewayUnit, registerGateway, serviceSummary } from "../src/persistence/gateway-cli.js";
import { probeLocalModel } from "../src/persistence/gateway-health.js";
import { sample } from "../src/persistence/gateway-soak.js";
import { createPlan, FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let f: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
let model: FakeAgentModel;
beforeEach(async () => {
  f = await fixtureWorkspace();
  model = new FakeAgentModel();
  app = createApp({ ...f.settings, executionProfile: "fast" }, new FakePlanningModel(), model);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await app.close();
  await f.cleanup();
});
async function approved() {
  const { store, engine } = app.services;
  const session = await engine.createSession("demo");
  await engine.generatePlan(session.id, "Append scrapyard");
  await engine.resolveApproval(session.id, true, store.currentPlanSeq(session.id));
  return session;
}
function runner(terminalLogsDir?: string) {
  const { store, multiAgent } = app.services;
  return new ContinuousRunner(store, multiAgent, {
    intervalMs: 5000,
    onError: (err) => {
      throw err;
    },
    terminalLogsDir,
  });
}
function expire() {
  const real = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(() => real() + 90_000);
}

it("[gateway.recovery] reopens the database at the Git/SQLite boundary and reconciles only the verified session commit once", async () => {
  const { store, engine, backend, multiAgent } = app.services;
  const session = await engine.createSession("demo"),
    held = await engine.createSession("demo");
  await engine.generatePlan(held.id, "Do not dispatch");
  const plan = createPlan(),
    parent = plan.tasks[0]?.id,
    child = randomUUID();
  if (!parent) throw Error("Missing first task");
  plan.tasks.push({ id: child, title: "Later", verification: "check", dependencies: [parent] });
  await engine.submitPlan(session.id, plan);
  await engine.resolveApproval(session.id, true, store.currentPlanSeq(session.id));
  const step = model.step.bind(model);
  vi.spyOn(model, "step").mockImplementation(async (...args) => {
    const result = await step(...args);
    if (args[0].role === "coder" && result.step.type === "final")
      result.step.artifact = {
        ...result.step.artifact,
        handoffs: [{ taskId: child, audience: "coder", text: "bounded note" }],
      };
    return result;
  });
  const db = join(f.root, "cut.sqlite3");
  const commit = backend.commitWorktree.bind(backend);
  vi.spyOn(backend, "commitWorktree").mockImplementation(async (...args) => {
    const sha = await commit(...args);
    await backup(store.database, db);
    void multiAgent.drain();
    return sha;
  });
  expect((await multiAgent.executeReadyTasks(session.id)).completedTaskIds).toEqual([parent]);
  const head = await backend.headSha(session.worktreePath);
  await app.close();
  app = createApp({ ...f.settings, databasePath: db }, new FakePlanningModel(), model);
  const fresh = app.services;
  const intent = fresh.store
    .listEvents(session.id)
    .find((e) => e.eventType === "TASK_COMMIT_INTENT");
  if (!intent) throw Error("Missing intent");
  expect(JSON.stringify(intent)).not.toContain("bounded note");
  expect(fresh.store.listTasks(session.id).find((t) => t.id === parent)?.status).toBe(
    "IN_PROGRESS",
  );
  expire();
  const dispatch = vi.spyOn(fresh.multiAgent, "executeReadyTasks").mockImplementation(async () => {
    throw Error("Unexpected dispatch");
  });
  // Keep the successor out of the runnable queue, never change task state directly.
  const inbox = fresh.store.workflowInbox(session.id);
  fresh.store.setWorkflowGate(
    {
      action: "gate",
      sessionId: session.id,
      planSeq: inbox.planSeq,
      taskId: child,
      attempt: 0,
      version: 0,
      held: true,
    },
    "WEB",
  );
  await runner().tick();
  await runner().tick();
  expect(dispatch).not.toHaveBeenCalled();
  expect(fresh.store.getSession(held.id).status).toBe("WAITING_APPROVAL");
  expect(fresh.store.listTasks(session.id).find((t) => t.id === parent)).toMatchObject({
    status: "DONE",
    attempt: 1,
    artifact: { recoveredCommit: head },
  });
  expect(fresh.store.workflowInbox(session.id).notes).toMatchObject([
    { text: "bounded note", taskId: child },
  ]);
  expect(fresh.store.getAgentRun(intent.agentRunId).status).toBe("completed");
  expect(fresh.store.getAgentRun(String(intent.payload.coderId)).status).toBe("completed");
  expect(await readFile(join(session.worktreePath, "hello.txt"), "utf8")).toBe(
    "hello\nscrapyard\n",
  );
  expect(await readFile(join(f.repoPath, "hello.txt"), "utf8")).toBe("hello\n");
});

async function claim() {
  const session = await approved();
  const { store } = app.services;
  const owner = store.createAgentRun({
    sessionId: session.id,
    role: "orchestrator",
    modelId: "fixture",
    parentRunId: store.getOrchestratorRunId(session.id),
    leaseDurationMs: 60000,
    worktreePath: session.worktreePath,
  });
  const task = store.claimReadyTask(session.id, owner, 60000);
  if (!task) throw Error("Missing claim");
  const coderId = store.createAgentRun({
    sessionId: session.id,
    role: "coder",
    modelId: "fixture",
    parentRunId: owner,
    leaseDurationMs: 60000,
    worktreePath: session.worktreePath,
  });
  return { session, task, owner, coderId };
}

it("[gateway.uncertain] blocks ambiguous effects, fences stale owners and never resends a mutation", async () => {
  const { session, task, owner } = await claim();
  const { store, multiAgent } = app.services;
  store.markTaskEffect(task);
  store.markTaskEffect(task);
  expect(
    store.listEvents(session.id).filter((e) => e.eventType === "TASK_EFFECT_STARTED"),
  ).toHaveLength(1);
  const run = vi.spyOn(multiAgent, "executeReadyTasks");
  expire();
  expect(() => store.markTaskEffect(task)).toThrow(/lease/);
  await runner().tick();
  await runner().tick();
  expect(run).not.toHaveBeenCalled();
  expect(store.listTasks(session.id)[0]).toMatchObject({ status: "BLOCKED", attempt: 1 });
  expect(store.getAgentRun(owner).status).toBe("failed");
});

it("[gateway.mismatch] refuses a dirty tree or another receipt even when the commit summary matches", async () => {
  const { session, task, owner, coderId } = await claim();
  const { backend, store } = app.services;
  const file = join(session.worktreePath, "hello.txt");
  await writeFile(file, "verified\n");
  const checkpoint = store.saveCheckpoint(
    await backend.createCheckpoint(session.worktreePath, session.id, "test"),
    coderId,
  );
  const nonce = store.markTaskEffect(task, { checkpoint, coderId });
  if (!nonce) throw Error("Missing nonce");
  const sha = await backend.commitWorktree(
    session.worktreePath,
    `task\n\nScrapyard-Receipt: ${nonce}`,
  );
  const check = (id: string) =>
    backend.verifyTaskCommit(session.repoPath, session.worktreePath, checkpoint, id);
  expect(await check(nonce)).toBe(sha);
  expect(await check(randomUUID())).toBeNull();
  expect(
    await backend.verifyTaskCommit(
      session.repoPath,
      session.worktreePath,
      { ...checkpoint, treeSha: sha },
      nonce,
    ),
  ).toBeNull();
  expect(
    await backend.verifyTaskCommit(
      session.repoPath,
      session.worktreePath,
      { ...checkpoint, parentSha: sha },
      nonce,
    ),
  ).toBeNull();
  await writeFile(file, "newer work\n");
  expire();
  await runner().tick();
  expect(store.getAgentRun(owner).status).toBe("failed");
  expect(store.listTasks(session.id)[0]?.status).toBe("BLOCKED");
  expect(await readFile(file, "utf8")).toBe("newer work\n");
});

it("[gateway.snapshots] retains both identical checkpoints created in the same Git timestamp", async () => {
  const { session, owner } = await claim();
  const { backend, store } = app.services;
  const save = async () =>
    store.saveCheckpoint(
      await backend.createCheckpoint(session.worktreePath, session.id, "retry"),
      owner,
    );
  const a = await save(),
    b = await save();
  expect(a.treeSha).toBe(b.treeSha);
  expect(a.parentSha).toBe(b.parentSha);
  expect(a.sha).not.toBe(b.sha);
  expect(store.getCheckpoint(session.id, a.sha).id).toBe(a.id);
});

it("[gateway.health] separates liveness, startup and cached local readiness, including a failed dependency", async () => {
  const fetch = vi.fn(async () => Response.json({ data: [{ id: "test-model" }] }));
  vi.stubGlobal("fetch", fetch);
  await app.close();
  app = createApp(
    { ...f.settings, apiToken: "test-only", continuousEnabled: true },
    new FakePlanningModel(),
    model,
  );
  const get = (url: string) => app.inject({ method: "GET", url });
  expect((await get("/healthz")).json()).toEqual({ status: "alive" });
  expect((await get("/startupz")).statusCode).toBe(200);
  expect(fetch).not.toHaveBeenCalled();
  const both = await Promise.all([get("/readyz"), get("/readyz")]);
  expect(both[0]?.json()).toEqual({
    status: "ready",
    checks: { model: true, database: true, scheduler: true, draining: false, continuous: true },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "other" }] }));
  expect(await probeLocalModel(f.settings)).toBe(false);
  expect(await probeLocalModel({ ...f.settings, modelBaseUrl: "https://example.org/v1" })).toBe(
    false,
  );
  expect(fetch).toHaveBeenCalledTimes(2);
  app.services.store.database.exec("PRAGMA query_only=ON");
  expect((await get("/readyz")).statusCode).toBe(503);
  app.services.store.database.exec("PRAGMA query_only=OFF");
  await app.gateway.drain();
  expect((await get("/readyz")).json().checks.draining).toBe(true);
  expect((await get("/startupz")).statusCode).toBe(503);
  expect((await get("/healthz")).statusCode).toBe(200);
});
it("[gateway.drain] finishes the current task but does not claim its successor", async () => {
  const { engine, store, multiAgent } = app.services;
  const session = await engine.createSession("demo"),
    plan = createPlan();
  const first = plan.tasks[0]?.id,
    second = randomUUID();
  if (!first) throw Error("Missing first task");
  plan.tasks.push({
    id: second,
    title: "second",
    verification: "check",
    dependencies: [first],
  });
  await engine.submitPlan(session.id, plan);
  await engine.resolveApproval(session.id, true, store.currentPlanSeq(session.id));
  const step = model.step.bind(model);
  vi.spyOn(model, "step").mockImplementationOnce(async (...args) => {
    void app.gateway.drain();
    return step(...args);
  });
  const result = await multiAgent.executeReadyTasks(session.id);
  await app.gateway.drain();
  expect(result.completedTaskIds).toEqual([first]);
  expect(store.listTasks(session.id).find((t) => t.id === second)?.attempt).toBe(0);
  await expect(multiAgent.executeReadyTasks(session.id)).rejects.toThrow(/draining/);
});
it("[gateway.service] installs a loopback-only managed service and restricts reports to safe fields", () => {
  const program = new Command();
  registerGateway(program);
  expect(program.commands[0]?.commands.map((c) => c.name())).toEqual([
    "install",
    "start",
    "stop",
    "restart",
    "status",
    "doctor",
    "soak",
  ]);
  const unit = gatewayUnit("/tmp/test root", "/tmp/test data", 8080);
  expect(unit).toContain("SCRAPYARD_HOST=127.0.0.1");
  expect(unit).toContain("WatchdogSec=90s");
  expect(unit).toContain("Restart=on-failure");
  expect(() => gatewayUnit("/tmp/\nExecStart=x", "/data", 8080)).toThrow(/Unsafe/);
  expect(() => gatewayUnit("/repos", "/data", 70000)).toThrow(/port/);
  const safe = serviceSummary(
    "LoadState=loaded\nActiveState=active\nSubState=running\nNRestarts=2\nWatchdogUSec=0\nEnvironment=secret",
  );
  expect(safe).toMatchObject({ active: true, restarts: 2, watchdog: false });
  expect(JSON.stringify(safe)).not.toContain("secret");
});
it("[gateway.soak] requires actual elapsed time and retains outages across restarts", () => {
  const ok = {
    installed: true,
    enabled: true,
    active: true,
    restart: true,
    watchdog: true,
    linger: true,
    started: true,
    ready: true,
    live: true,
    database: true,
    scheduler: true,
    model: true,
    continuous: true,
    draining: false,
    restarts: 0,
    memoryBytes: 8,
  };
  let state = sample(undefined, 0, 8080, 24, ok);
  for (let i = 1; i <= 1440; i++) state = sample(state, i * 60000, 8080, 24, ok);
  expect(state).toMatchObject({ state: "passed", samples: 1441, failures: 0, missed: 0 });
  const interrupted = sample(sample(undefined, 0, 8080, 72, ok), 120000, 8080, 72, null);
  expect(interrupted).toMatchObject({ state: "observing", failures: 1, missed: 1 });
  expect(sample(interrupted, 72 * 3600000, 8080, 72, { ...ok, restarts: 1 })).toMatchObject({
    state: "degraded",
    restarts: 1,
    failures: 1,
  });
  expect(() => sample(interrupted, 0, 8080, 72, ok)).toThrow(/clock/);
});
it("[gateway.maintenance] distinguishes an absent log directory from a failure and detects a stalled scan", async () => {
  const missing = runner(join(f.root, "missing"));
  await expect(missing.runDiskGc()).resolves.toMatchObject({ removedLogs: 0 });
  await expect(runner(join(f.repoPath, "hello.txt")).runDiskGc()).rejects.toMatchObject({
    code: "ENOTDIR",
  });
  expect(missing.responsive(performance.now() + 90000)).toBe(false);
});
it("[gateway.lines] keeps identical numbered symbol excerpts across LF and CRLF", async () => {
  const filePath = "sample.ts";
  for (const eol of ["\r\n", "\n"]) {
    await writeFile(
      join(f.repoPath, filePath),
      ["// sample", "export function name(){", "  return 1;", "}", ""].join(eol),
    );
    expect(
      (await readSymbol(f.repoPath, { filePath, includeContext: false, startLine: 2, endLine: 3 }))
        .content,
    ).toBe("    2 | export function name(){\n    3 |   return 1;");
  }
});

it("[gateway.pause] keeps a human pause through drain and restart without consuming a queue slot", async () => {
  const session = await approved();
  app.services.controls.pause(session.id);
  const pending = app.services.multiAgent.executeReadyTasks(session.id);
  await app.gateway.drain();
  expect((await pending).completedTaskIds).toEqual([]);
  await app.close();
  app = createApp({ ...f.settings, executionProfile: "fast" }, new FakePlanningModel(), model);
  const { store, controls } = app.services;
  expect(controls.getState(session.id).paused).toBe(true);
  const scan = runner();
  await scan.tick();
  expect(scan.activeSessionIds()).toEqual([]);
  expect(store.listTasks(session.id)[0]?.attempt).toBe(0);
  controls.resume(session.id);
  await scan.tick();
  expect(store.listTasks(session.id)[0]?.status).toBe("DONE");
  await scan.stop();
});
