import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { PlanSpec } from "@scrapyard/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import { createApp } from "../src/http/app.js";
import { loadRuntimeManifestOverrides } from "../src/manifest-runtime.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import type { AgentModel, AgentStepGeneration } from "../src/model/types.js";
import { ContinuousRunner } from "../src/persistence/continuous-runner.js";
import { createServices } from "../src/services.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace, helloPatch } from "./helpers.js";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) {
      await cleanup();
    }
  }
});

describe("v0.6 autonomous 24/7 closed-loop harness", () => {
  it("closes the Meta-Harness loop so evolved scrapyard.manifest.yaml overrides govern subsequent runs", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    const services = createServices(
      { ...fixture.settings, executionProfile: "thorough" },
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    cleanups.push(async () => services.store.close());

    const session = await services.engine.createSession("demo");
    await fs.writeFile(
      path.join(session.worktreePath, "scrapyard.manifest.yaml"),
      `version: "0.9.0"
kv_cache_policy:
  freeze_system_prefix: true
  compaction_trigger_ratio: 0.75
routing:
  explorer:
    max_parallel: 1
  coder:
    best_of_n: 1
    max_repair_rounds: 1
hooks:
  pre_tool_use: []
  post_tool_use: []
  on_stop: []
`,
      "utf8",
    );
    await services.engine.generatePlan(session.id, "Update greeting");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );

    // First run obeys initial manifest best_of_n: 1
    const firstRun = await services.multiAgent.executeReadyTasks(session.id);
    expect(firstRun.candidatesTried).toBe(1);

    // Record a failed run so Meta-Harness passRate drops below 0.8
    const failedRunId = services.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: "test-model",
      worktreePath: session.worktreePath,
    });
    services.store.finishAgentRun(failedRunId, {
      status: "failed",
      wallTimeMs: 400,
      promptTokens: 500,
      cachedTokens: 0,
      completionTokens: 50,
    });
    const failedRunId2 = services.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: "test-model",
      worktreePath: session.worktreePath,
    });
    services.store.finishAgentRun(failedRunId2, {
      status: "failed",
      wallTimeMs: 400,
      promptTokens: 500,
      cachedTokens: 0,
      completionTokens: 50,
    });

    const metrics = services.metaHarness.metrics(session.id);
    expect(metrics.averageTokensPerRun).toBeGreaterThan(0);

    const proposal = await services.metaHarness.propose(session.id);
    expect(proposal).not.toBeNull();
    if (!proposal) {
      throw new Error("expected proposal");
    }
    const replay = await services.metaHarness.shadowReplay(proposal.id);
    expect(replay.passed).toBe(true);
    const applied = await services.metaHarness.apply(proposal.id);
    expect(applied.status).toBe("applied");

    // Verify evolved manifest overrides are now read by runtime
    const evolved = await loadRuntimeManifestOverrides(session.worktreePath);
    expect(evolved.coderBestOfN).toBe(2);
    expect(evolved.maxRepairRounds).toBe(2);
    expect(evolved.compactionTriggerRatio).toBe(0.65);

    // Subsequent task execution actually obeys evolved best_of_n = 2!
    const nextSession = await services.engine.forkSession(session.id);
    const nextPlan: PlanSpec = {
      objective: "Second task after evolution",
      summary: "Verify evolved best_of_n takes effect",
      tasks: [
        {
          id: randomUUID(),
          title: "Append second line",
          verification: "hello.txt updated",
        },
      ],
    };
    // Put nextSession back to PLAN via steer/reject? Simpler: create fresh plan on forked worktree with evolved manifest
    await fs.writeFile(path.join(nextSession.worktreePath, "hello.txt"), "hello\n", "utf8");
    const taskId = randomUUID();
    const freshSession = await services.engine.createSession("demo");
    await fs.copyFile(
      path.join(session.worktreePath, "scrapyard.manifest.yaml"),
      path.join(freshSession.worktreePath, "scrapyard.manifest.yaml"),
    );
    await services.engine.submitPlan(freshSession.id, {
      ...nextPlan,
      tasks: [{ id: taskId, title: "Append line", verification: "hello.txt updated" }],
    });
    await services.engine.resolveApproval(
      freshSession.id,
      true,
      services.engine.store.currentPlanSeq(freshSession.id),
    );
    const secondRun = await services.multiAgent.executeReadyTasks(freshSession.id);
    expect(secondRun.candidatesTried).toBe(2);
  });

  it("runs multiple sessions concurrently in ContinuousRunner without head-of-line blocking and runs Disk GC", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    const completionOrder: string[] = [];
    const concurrentModel: AgentModel = {
      modelId: "concurrent-test-model",
      async step(definition, turn): Promise<AgentStepGeneration> {
        if (definition.role === "coder") {
          const isSlow = String(turn.artifacts.taskTitle ?? "").includes("SLOW");
          await new Promise((resolve) => setTimeout(resolve, isSlow ? 260 : 15));
          completionOrder.push(isSlow ? "SLOW" : "FAST");
          return {
            step: { type: "final", content: helloPatch(), artifact: { patch: helloPatch() } },
            promptTokens: 20,
            cachedTokens: 0,
            completionTokens: 10,
          };
        }
        return {
          step: { type: "final", content: "ok", artifact: { approved: true, reason: "ok" } },
          promptTokens: 10,
          cachedTokens: 0,
          completionTokens: 5,
        };
      },
    };

    const services = createServices(fixture.settings, new FakePlanningModel(), concurrentModel);
    cleanups.push(async () => services.store.close());

    const slowSession = await services.engine.createSession("demo");
    await services.engine.submitPlan(slowSession.id, {
      objective: "Slow job",
      summary: "Slow",
      tasks: [{ id: randomUUID(), title: "SLOW task", verification: "done" }],
    });
    await services.engine.resolveApproval(
      slowSession.id,
      true,
      services.engine.store.currentPlanSeq(slowSession.id),
    );

    const fastSession = await services.engine.createSession("demo");
    await services.engine.submitPlan(fastSession.id, {
      objective: "Fast job",
      summary: "Fast",
      tasks: [{ id: randomUUID(), title: "FAST task", verification: "done" }],
    });
    await services.engine.resolveApproval(
      fastSession.id,
      true,
      services.engine.store.currentPlanSeq(fastSession.id),
    );

    const logsDir = path.join(fixture.settings.dataDir, "terminal-logs");
    await fs.mkdir(logsDir, { recursive: true });

    const runner = new ContinuousRunner(services.store, services.multiAgent, {
      intervalMs: 1_000,
      onError: () => undefined,
      maxConcurrentSessions: 4,
      backend: services.backend,
      worktreeRetentionMs: 60_000,
      terminalLogsDir: logsDir,
    });

    await runner.tick({ awaitJobs: false });
    expect(runner.activeSessionIds()).toHaveLength(2);
    await runner.stop();

    // FAST session completed before SLOW session despite being queued second!
    expect(completionOrder[0]).toBe("FAST");
    expect(completionOrder[1]).toBe("SLOW");

    // Mark fastSession completed, seed stale log, and run Disk GC
    await fs.writeFile(path.join(logsDir, "stale.log"), "old output", "utf8");
    await services.engine.completeSession(fastSession.id);
    const gc = await runner.runDiskGc(0);
    expect(gc.removedWorktrees).toContain(fastSession.id);
    expect(gc.removedLogs).toBe(1);
    const gcEvents = services.store.listEvents(fastSession.id, 0, 100);
    expect(gcEvents.some((event) => event.eventType === "WORKTREE_GC")).toBe(true);
  });

  it("retries transient HTTP 429/503 responses with backoff and triggers mid-loop context projection", async () => {
    let calls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("rate limited", { status: 429 });
      }
      if (calls === 2) {
        return new Response("upstream busy", { status: 503 });
      }
      return new Response(
        JSON.stringify({
          choices: [
            { message: { role: "assistant", content: '{"content":"ok","artifact":null}' } },
          ],
          usage: { prompt_tokens: 15, completion_tokens: 5 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const adapter = new OpenAICompatibleAgentModel(
      "https://127.0.0.1/v1",
      "test-model",
      "test-key",
      10,
    );
    const coderDef = new AgentDefinitionRegistry().forRole("coder");
    const retried = await adapter.step(
      coderDef,
      {
        sessionId: randomUUID(),
        agentRunId: randomUUID(),
        objective: "retry test",
        systemPrompt: "sys",
        observations: [],
        artifacts: {},
      },
      [],
    );
    expect(calls).toBe(3);
    expect(retried.step.type).toBe("final");

    // Mid-loop deterministic context projection test
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);
    const sawMidLoopProjection: string[] = [];
    let coderStep = 0;
    const longLoopModel: AgentModel = {
      modelId: "mid-loop-model",
      async step(definition, turn): Promise<AgentStepGeneration> {
        if (definition.role === "verifier") {
          return {
            step: { type: "final", content: "ok", artifact: { approved: true, reason: "ok" } },
            promptTokens: 10,
            cachedTokens: 0,
            completionTokens: 5,
          };
        }
        if (typeof turn.artifacts.midLoopProjection === "string") {
          sawMidLoopProjection.push(turn.artifacts.midLoopProjection);
        }
        coderStep += 1;
        if (coderStep <= 3) {
          return {
            step: {
              type: "tool",
              call: {
                id: randomUUID(),
                name: "filesystem.read_file",
                group: "filesystem",
                arguments: { path: `big-${coderStep}.txt` },
              },
            },
            promptTokens: 20,
            cachedTokens: 0,
            completionTokens: 10,
          };
        }
        return {
          step: { type: "final", content: helloPatch(), artifact: { patch: helloPatch() } },
          promptTokens: 20,
          cachedTokens: 0,
          completionTokens: 10,
        };
      },
    };

    const services = createServices(
      { ...fixture.settings, compactionTriggerChars: 4_000 },
      new FakePlanningModel(),
      longLoopModel,
    );
    cleanups.push(async () => services.store.close());

    const session = await services.engine.createSession("demo");
    // Distinct inputs must still trigger compaction after exact repeats
    // are refined. The paired case is covered by [input.beforecompact].
    for (const part of [1, 2, 3])
      await fs.writeFile(
        path.join(session.worktreePath, `big-${part}.txt`),
        `${String(part).repeat(2_500)}\n`,
        "utf8",
      );
    await services.engine.generatePlan(session.id, "Read big file then patch");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const result = await services.multiAgent.executeReadyTasks(session.id);
    expect(result.completedTaskIds).toHaveLength(1);
    expect(sawMidLoopProjection.length).toBeGreaterThan(0);
    expect(sawMidLoopProjection[0]).toContain("[Deterministic Working State Projection]");
    const events = services.store.listEvents(session.id, 0, 200);
    expect(
      events.some(
        (event) => event.eventType === "CONTEXT_PROJECTED" && event.payload.mode === "mid-loop",
      ),
    ).toBe(true);
  });

  it("continues independent ready tasks after a single BLOCKED task and serves upgraded monitor controls", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    const partialFailModel: AgentModel = {
      modelId: "partial-fail-model",
      async step(definition, turn): Promise<AgentStepGeneration> {
        const title = String(turn.artifacts.taskTitle ?? "");
        if (definition.role === "coder") {
          if (title.includes("FAIL_ME")) {
            return {
              step: { type: "final", content: "cannot solve", artifact: null },
              promptTokens: 10,
              cachedTokens: 0,
              completionTokens: 5,
            };
          }
          return {
            step: { type: "final", content: helloPatch(), artifact: { patch: helloPatch() } },
            promptTokens: 10,
            cachedTokens: 0,
            completionTokens: 5,
          };
        }
        return {
          step: { type: "final", content: "ok", artifact: { approved: true, reason: "ok" } },
          promptTokens: 10,
          cachedTokens: 0,
          completionTokens: 5,
        };
      },
    };

    const app = createApp(
      { ...fixture.settings, executionProfile: "fast", maxRepairRounds: 0 },
      new FakePlanningModel(),
      partialFailModel,
    );
    cleanups.push(async () => app.close());

    const failId = randomUUID();
    const okId = randomUUID();
    const session = await app.services.engine.createSession("demo");
    await app.services.engine.submitPlan(session.id, {
      objective: "Two independent tasks",
      summary: "Task 1 fails, Task 2 succeeds",
      tasks: [
        { id: failId, title: "FAIL_ME task", verification: "will fail" },
        { id: okId, title: "SUCCEED task", verification: "hello.txt updated" },
      ],
    });
    await app.services.engine.resolveApproval(
      session.id,
      true,
      app.services.engine.store.currentPlanSeq(session.id),
    );

    const result = await app.services.multiAgent.executeReadyTasks(session.id);
    expect(result.blockedTaskIds).toEqual([failId]);
    expect(result.completedTaskIds).toEqual([okId]);

    const monitorRes = await app.inject({ method: "GET", url: "/monitor" });
    expect(monitorRes.statusCode).toBe(200);
    expect(monitorRes.body).toContain("profileSelect");
    expect(monitorRes.body).toContain("stopBtn");
    expect(monitorRes.body).toContain("forkBtn");
    expect(monitorRes.body).toContain("landBtn");
    expect(monitorRes.body).toContain("proposeBtn");
  });
});
