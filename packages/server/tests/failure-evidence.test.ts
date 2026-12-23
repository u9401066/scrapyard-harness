// SPDX-License-Identifier: Apache-2.0
import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import { setGoalsRequestSchema } from "@scrapyard/protocol";
import { expect, it, onTestFinished, vi } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import type { AgentModel } from "../src/model/types.js";
import { createServices } from "../src/services.js";
import { EventStore } from "../src/store/event-store.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

it("retains a failed tool attempt after a successful recovery and store restart", async ({
  onTestFinished,
}) => {
  const fixture = await fixtureWorkspace();
  onTestFinished(fixture.cleanup);
  const fallback = new FakeAgentModel();
  const model: AgentModel = {
    modelId: "test",
    async step(definition, turn, tools, _signal, onRejected) {
      if (definition.role === "coder" && !turn.observations.length) {
        onRejected?.({ kind: "unknown-tool", attempt: 1, limit: 3 });
        onRejected?.({ kind: "invalid-response", reason: "text-tool", attempt: 2, limit: 3 });
        return {
          step: {
            type: "tool",
            call: {
              id: randomUUID(),
              name: "filesystem.read_file",
              group: "filesystem",
              arguments: { path: "missing-private-file.txt" },
            },
          },
          promptTokens: 12,
          cachedTokens: 3,
          completionTokens: 4,
        };
      }
      return fallback.step(definition, turn, tools);
    },
  };
  const services = createServices(fixture.settings, new FakePlanningModel(), model);
  let id: string;
  try {
    const session = await services.engine.createSession("demo");
    id = session.id;
    await services.engine.generatePlan(id, "Update the greeting");
    await services.engine.resolveApproval(id, true, services.engine.store.currentPlanSeq(id));
    const outcome = await services.multiAgent.executeReadyTasks(id);
    expect(outcome.completedTaskIds).toHaveLength(1);
  } finally {
    services.store.close();
  }
  const restarted = new EventStore(fixture.settings.databasePath);
  try {
    restarted.initialize();
    const events = restarted.listEvents(id);
    const failures = events.filter((e) => e.eventType === "KERNEL_FAILURE");
    expect(failures).toHaveLength(1);
    const failure = failures[0]!;
    expect(events.find((e) => e.eventType === "MODEL_RESPONSE_REJECTED")).toMatchObject({
      agentRunId: failure.agentRunId,
      payload: { kind: "unknown-tool", role: "coder", attempt: 1, limit: 3 },
    });
    expect(events.filter((e) => e.eventType === "MODEL_RESPONSE_REJECTED").at(1)?.payload).toEqual({
      kind: "invalid-response",
      reason: "text-tool",
      role: "coder",
      attempt: 2,
      limit: 3,
    });
    expect(failure.payload).toEqual({
      kind: "tool-error",
      code: "ENOENT",
      step: 1,
      limit: 16,
      priorFailures: 0,
      role: "coder",
      tool: "filesystem.read_file",
      bundles: [],
      promptTokens: 12,
      completionTokens: 4,
    });
    expect(
      events.some(
        (e) =>
          e.eventType === "SUBAGENT_RESULT" &&
          e.agentRunId === failure.agentRunId &&
          e.payload.ok === true &&
          e.seq > failure.seq,
      ),
    ).toBe(true);
    expect(JSON.stringify(failure)).not.toContain("missing-private-file");
  } finally {
    restarted.close();
  }
});

// Reduced from the local / 401 regression. Unknown native calls must stay
// rejected even when a later response names a valid operation.
it.each([
  [true, 0],
  [true, 1],
  [true, 8],
  [false, 0],
] as const)(
  "repairs only within the scoped function list (LSP %s, prefix %i)",
  async (enabled, prefix) => {
    const requests: string[] = [];
    const attempts: unknown[] = [];
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      requests.push(String(init?.body));
      const valid = enabled && requests.length === 2;
      return Response.json({
        choices: [
          {
            message: {
              tool_calls: [
                // Even a valid prefix must not run when a later call is unknown.
                ...(!valid && enabled
                  ? Array.from({ length: prefix }, () => ({
                      function: { name: "lsp_refactor", arguments: "{}" },
                    }))
                  : []),
                {
                  function: {
                    name: valid ? "lsp_refactor" : "private-undeclared-name",
                    arguments: JSON.stringify({ action: "rename_symbol" }),
                  },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 50, completion_tokens: 10 },
      });
    });
    onTestFinished(() => {
      fetch.mockRestore();
    });
    const model = new OpenAICompatibleAgentModel("http://localhost/v1", "fixture", "local", 1);
    const result = model.step(
      new AgentDefinitionRegistry().forRole("coder"),
      {
        sessionId: "session",
        agentRunId: "run",
        objective: "更名",
        systemPrompt: "test",
        artifacts: {},
        observations: [],
      },
      [
        {
          name: enabled ? "lsp_refactor" : "filesystem.read_file",
          group: enabled ? "lsp" : "filesystem",
          description: "scoped",
          readOnly: !enabled,
        },
      ],
      undefined,
      (event) => {
        attempts.push(event);
      },
    );
    if (enabled) {
      await expect(result).resolves.toMatchObject({
        step: { type: "tool", call: { name: "lsp_refactor" } },
        promptTokens: 100,
      });
      expect(requests[1]).toContain("rename_symbol");
    } else {
      await expect(result).rejects.toThrow("unknown tool name");
      expect(requests).toHaveLength(3);
      expect(requests[1]).not.toContain("lsp_refactor");
      expect(requests[1]).toContain("filesystem__read_file");
    }
    expect(attempts).toEqual(
      Array.from({ length: enabled ? 1 : 3 }, (_, i) => ({
        kind: "unknown-tool",
        attempt: i + 1,
        limit: 3,
      })),
    );
    expect(requests.join("")).not.toContain("private-undeclared-name");
  },
);

it.each(["coder", "verifier"] as const)(
  "keeps an empty %s scope closed in the scheduler and subgoal verifier",
  async (role) => {
    const fixture = await fixtureWorkspace();
    const fallback = new FakeAgentModel();
    const attempts: string[][] = [];
    const model: AgentModel = {
      modelId: "test",
      async step(definition, turn, tools) {
        if (definition.role === role && !turn.observations.length) {
          attempts.push(tools.map((tool) => tool.name));
          return {
            step: {
              type: "tool",
              call: {
                id: randomUUID(),
                name: "filesystem.read_file",
                group: "filesystem",
                arguments: { path: "hello.txt" },
              },
            },
            promptTokens: 10,
            cachedTokens: 0,
            completionTokens: 3,
          };
        }
        return fallback.step(definition, turn, tools);
      },
    };
    const services = createServices(fixture.settings, new FakePlanningModel(), model);
    const restricted = {
      ...services.agentDefinitions.get(role),
      toolGroups: ["filesystem" as const],
      toolNames: [],
    };
    const spy = vi
      .spyOn(services.agentDefinitions, "loadProjectDefinitions")
      .mockResolvedValue([restricted]);
    try {
      const session = await services.engine.createSession("demo");
      const id = session.id;
      if (role === "coder") {
        await services.engine.generatePlan(id, "Update greeting");
        await services.engine.resolveApproval(id, true, services.engine.store.currentPlanSeq(id));
        await services.multiAgent.executeReadyTasks(id);
      } else {
        services.goals!.setGoals(
          id,
          setGoalsRequestSchema.parse({
            goals: [
              {
                title: "Check greeting",
                acceptanceCriteria: ["Greeting matches"],
                verifierAgent: "verifier",
              },
            ],
          }),
        );
        await services.goals!.verifySubGoals(id);
      }
      expect(attempts).toEqual([[]]);
      const failures = services.store
        .listEvents(id)
        .filter((e) => e.eventType === "KERNEL_FAILURE");
      expect(failures).toHaveLength(1);
      expect(failures[0]?.payload).toMatchObject({
        kind: "unavailable",
        role,
        step: 1,
        tool: null,
      });
    } finally {
      spy.mockRestore();
      services.store.close();
      await fixture.cleanup();
    }
  },
);
