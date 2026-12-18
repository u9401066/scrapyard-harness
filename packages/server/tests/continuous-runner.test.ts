import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContinuousRunner } from "../src/persistence/continuous-runner.js";
import { createServices } from "../src/services.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

describe("ContinuousRunner", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("keeps the task and its coder leased throughout a slow model call", async () => {
    const model = new FakeAgentModel();
    let started!: () => void;
    let release!: () => void;
    const entering = new Promise<void>((resolve) => {
      started = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const step = model.step.bind(model);
    model.step = async (...args) => {
      started();
      await waiting;
      return step(...args);
    };
    const services = createServices(fixture.settings, new FakePlanningModel(), model);
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Update hello.txt");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const job = services.multiAgent.executeReadyTasks(session.id);
    try {
      await entering;
      await vi.advanceTimersByTimeAsync(90_000);
      expect(services.store.listExpiredAgentRuns()).toEqual([]);
      const task = services.store.listTasks(session.id)[0];
      expect(task?.leaseExpiresAt).toBeGreaterThan(Date.now());
      if (!task) throw new Error("Missing task");
      expect(() => services.store.updateTask(task.id, session.id, "DONE", "stale-run")).toThrow(
        "lease",
      );
      release();
      expect((await job).completedTaskIds).toEqual([task.id]);
      expect(services.store.listTasks(session.id)[0]?.attempt).toBe(1);
    } finally {
      release();
      await job;
      vi.useRealTimers();
      services.store.close();
    }
  });

  it("recovers an expired lease and resumes the durable task queue", async () => {
    const services = createServices(
      fixture.settings,
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Append scrapyard");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const staleRunId = services.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: "stale-model",
      parentRunId: services.store.getOrchestratorRunId(session.id),
      worktreePath: session.worktreePath,
      leaseDurationMs: 1,
    });
    expect(services.store.claimReadyTask(session.id, staleRunId, 1)?.status).toBe("IN_PROGRESS");
    await new Promise((resolve) => setTimeout(resolve, 5));

    const onError = vi.fn();
    const runner = new ContinuousRunner(services.store, services.multiAgent, {
      intervalMs: 100,
      onError,
    });
    await runner.tick();
    expect(onError).not.toHaveBeenCalled();
    expect(services.store.listTasks(session.id)[0]?.status).toBe("DONE");
    expect(
      services.store.listEvents(session.id).some((event) => event.eventType === "AGENT_RECOVERED"),
    ).toBe(true);
    expect(
      services.store.listAgentRuns(session.id).find((run) => run.id === staleRunId)?.status,
    ).toBe("failed");
    services.store.close();
  });
});
