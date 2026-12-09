import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServices } from "../src/services.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

describe("MultiAgentScheduler", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("runs explorers and Best-of-N candidates without polluting the source repo", async () => {
    const services = createServices(
      fixture.settings,
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Append scrapyard");
    await services.engine.resolveApproval(session.id, true);

    const result = await services.multiAgent.executeReadyTasks(session.id);
    expect(
      result.completedTaskIds,
      JSON.stringify({
        tasks: services.store.listTasks(session.id),
        events: services.store
          .listEvents(session.id)
          .filter((event) => event.eventType === "SUBAGENT_RESULT")
          .map((event) => event.payload),
      }),
    ).toHaveLength(1);
    expect(result.blockedTaskIds).toEqual([]);
    expect(result.candidatesTried).toBe(2);
    expect(await fs.readFile(path.join(session.worktreePath, "hello.txt"), "utf8")).toBe(
      "hello\nscrapyard\n",
    );
    expect(await fs.readFile(path.join(fixture.repoPath, "hello.txt"), "utf8")).toBe("hello\n");
    expect(services.store.listTasks(session.id)[0]?.status).toBe("DONE");
    expect(services.engine.taskRoute(session.id)).toMatchObject({
      sessionId: session.id,
      workflowMode: "ACT",
      steps: [
        {
          status: "DONE",
          verification: expect.stringContaining("hello.txt"),
        },
      ],
      agentRuns: expect.arrayContaining([
        expect.objectContaining({ role: "explorer" }),
        expect.objectContaining({ role: "coder" }),
        expect.objectContaining({ role: "verifier" }),
      ]),
    });
    const events = services.store.listEvents(session.id);
    expect(events.filter((event) => event.eventType === "SUBAGENT_DISPATCHED")).toHaveLength(8);
    expect(events.filter((event) => event.eventType === "SUBAGENT_RESULT")).toHaveLength(8);
    const coderResults = events.filter(
      (event) => event.eventType === "SUBAGENT_RESULT" && event.payload.role === "coder",
    );
    expect(coderResults).toHaveLength(2);
    expect(
      coderResults.every(
        (event) =>
          event.payload.structuralDiff &&
          typeof event.payload.structuralDiff === "object" &&
          "summary" in event.payload.structuralDiff,
      ),
    ).toBe(true);
    expect(
      services.store
        .listAgentRuns(session.id)
        .filter((run) => run.role === "coder")
        .every((run) => run.status === "completed"),
    ).toBe(true);
    services.store.close();
  });
});
