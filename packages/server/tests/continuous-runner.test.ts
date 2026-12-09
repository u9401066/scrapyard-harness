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

  it("recovers an expired lease and resumes the durable task queue", async () => {
    const services = createServices(
      fixture.settings,
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Append scrapyard");
    await services.engine.resolveApproval(session.id, true);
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
