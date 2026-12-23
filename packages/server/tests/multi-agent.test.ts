import { promises as fs } from "node:fs";
import path from "node:path";
import type { KernelTurn } from "@scrapyard/kernel";
import type { AgentDefinition } from "@scrapyard/protocol";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentModel, AgentStepGeneration, AgentToolDescriptor } from "../src/model/types.js";
import { createServices } from "../src/services.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace, helloPatch } from "./helpers.js";

describe("MultiAgentScheduler", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("applies a text-only model diff with no final newline through the normal gates", async () => {
    const fallback = new FakeAgentModel();
    const model: AgentModel = {
      modelId: fallback.modelId,
      async step(definition, turn, tools) {
        const result = await fallback.step(definition, turn, tools);
        if (definition.role === "coder") {
          result.step = { type: "final", content: helloPatch().trimEnd(), artifact: null };
        }
        return result;
      },
    };
    const services = createServices(fixture.settings, new FakePlanningModel(), model);
    try {
      const session = await services.engine.createSession("demo");
      await services.engine.generatePlan(session.id, "Update the greeting");
      await services.engine.resolveApproval(
        session.id,
        true,
        services.engine.store.currentPlanSeq(session.id),
      );
      const result = await services.multiAgent.executeReadyTasks(session.id);
      expect(result.completedTaskIds).toHaveLength(1);
      expect(await fs.readFile(path.join(session.worktreePath, "hello.txt"), "utf8")).toBe(
        "hello\nscrapyard\n",
      );
    } finally {
      services.store.close();
    }
  });

  it("[activity.dispatch] runs explorers and Best-of-N candidates without polluting the source repo", async () => {
    const services = createServices(
      { ...fixture.settings, executionProfile: "thorough" },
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

    const background = services.multiAgent.executeReadyTasks(session.id);
    const fromWeb = services.multiAgent.executeReadyTasks(session.id);
    expect(fromWeb).toBe(background);
    const result = await background;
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
    const actual = services.engine.taskRoute(session.id);
    const activity = actual.agentActivity!.runs;
    expect(activity).toHaveLength(8);
    const children = (role: string) =>
      activity.filter((x) => actual.agentRuns.find((r) => r.id === x.id)!.role === role);
    const explorers = children("explorer").map((x) => x.id);
    expect(explorers).toHaveLength(4);
    for (const candidate of children("coder")) {
      expect(candidate.events[0]?.sources).toEqual(explorers);
      expect(candidate.events.at(-1)?.kind).toBe("reviewed");
    }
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

  it("uses entity merge when a verified candidate patch conflicts with the main worktree", async () => {
    await fs.mkdir(path.join(fixture.repoPath, "src"), { recursive: true });
    await fs.writeFile(
      path.join(fixture.repoPath, "src/service.ts"),
      `export class Service {
  base() {
    return true;
  }
}
`,
    );
    await execa("git", ["add", "."], { cwd: fixture.repoPath });
    await execa("git", ["commit", "-m", "add service fixture"], {
      cwd: fixture.repoPath,
    });

    const candidateModel: AgentModel = {
      modelId: "entity-merge-model",
      async step(
        definition: AgentDefinition,
        _turn: KernelTurn,
        _tools: readonly AgentToolDescriptor[],
      ): Promise<AgentStepGeneration> {
        if (definition.role === "coder") {
          const patch = `diff --git a/src/service.ts b/src/service.ts
--- a/src/service.ts
+++ b/src/service.ts
@@ -2,4 +2,8 @@ export class Service {
   base() {
     return true;
   }
+
+  right() {
+    return "right";
+  }
 }
`;
          return {
            step: {
              type: "final",
              content: patch,
              artifact: { patch },
            },
            promptTokens: 10,
            cachedTokens: 0,
            completionTokens: 10,
          };
        }
        if (definition.role === "verifier") {
          return {
            step: {
              type: "final",
              content: "approved",
              artifact: { approved: true, reason: "valid" },
            },
            promptTokens: 5,
            cachedTokens: 0,
            completionTokens: 5,
          };
        }
        return {
          step: {
            type: "final",
            content: "one class",
            artifact: { summary: "Service class" },
          },
          promptTokens: 5,
          cachedTokens: 0,
          completionTokens: 5,
        };
      },
    };
    const services = createServices(
      { ...fixture.settings, executionProfile: "thorough" },
      new FakePlanningModel(),
      candidateModel,
    );
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Add methods");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    await fs.writeFile(
      path.join(session.worktreePath, "src/service.ts"),
      `export class Service {
  base() {
    return true;
  }

  left() {
    return "left";
  }
}
`,
    );
    const result = await services.multiAgent.executeReadyTasks(session.id);
    expect(result.blockedTaskIds).toEqual([]);
    const merged = await fs.readFile(path.join(session.worktreePath, "src/service.ts"), "utf8");
    expect(merged).toContain("left()");
    expect(merged).toContain("right()");
    services.store.close();
  });
});
