import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LlamaContextEngine } from "../src/context/llama.js";
import { OpenAICompatiblePlanningModel } from "../src/model/openai.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import { createPlan } from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("llama.cpp context affinity", () => {
  it("pins the orchestrator to slot zero and keeps a subagent run on one slot", () => {
    const context = new LlamaContextEngine("http://127.0.0.1:8081", 0, [1, 2]);
    const runId = randomUUID();
    expect(context.requestFields("orchestrator")).toEqual({
      id_slot: 0,
      cache_prompt: true,
    });
    expect(context.assignSlot("coder", runId)).toBe(1);
    expect(context.assignSlot("coder", runId)).toBe(1);
    expect(context.assignSlot("verifier", randomUUID())).toBe(2);
  });

  it("adds slot/cache fields to planning and subagent OpenAI-compatible requests", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    bodies.length === 1
                      ? JSON.stringify(createPlan("Plan"))
                      : JSON.stringify({
                          type: "final",
                          content: "done",
                          artifact: { approved: true },
                        }),
                },
              },
            ],
            usage: {},
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
    const context = new LlamaContextEngine("http://127.0.0.1:8081", 0, [1, 2, 3]);
    const planning = new OpenAICompatiblePlanningModel(
      "http://127.0.0.1:8081/v1",
      "model",
      "local",
      5,
      context,
    );
    await planning.generatePlan("Plan", "repo");
    expect(bodies[0]).toMatchObject({ id_slot: 0, cache_prompt: true });

    const agent = new OpenAICompatibleAgentModel(
      "http://127.0.0.1:8081/v1",
      "model",
      "local",
      5,
      context,
    );
    const runId = randomUUID();
    await agent.step(
      {
        name: "coder",
        role: "coder",
        description: "Code",
        toolGroups: [],
        toolNames: [],
        modelRoute: "coder",
        systemPrompt: "Implement.",
        maxParallel: 1,
        bestOfN: 1,
      },
      {
        sessionId: randomUUID(),
        agentRunId: runId,
        objective: "code",
        systemPrompt: "stable",
        observations: [],
        artifacts: {},
      },
      [],
    );
    expect(bodies[1]).toMatchObject({ id_slot: 1, cache_prompt: true });
  });

  it("reads real llama-server slot health instead of inferring KV state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify([
              { id: 0, n_ctx: 131_072, n_past: 8_192, cache_tokens: 4_096, is_processing: false },
            ]),
            { status: 200 },
          ),
      ),
    );
    const context = new LlamaContextEngine("http://127.0.0.1:8081");
    await expect(context.inspectSlotHealth(0)).resolves.toEqual({
      slotId: 0,
      nPast: 8_192,
      cacheTokens: 4_096,
      contextSize: 131_072,
      isProcessing: false,
    });
  });
});
