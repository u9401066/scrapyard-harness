import { randomUUID } from "node:crypto";
import type { KernelStep } from "@scrapyard/protocol";
import { describe, expect, it } from "vitest";
import { MicroKernel, type StepModel, type ToolExecutor } from "../src/index.js";

describe("MicroKernel", () => {
  it("isolates model steps and feeds scoped tool observations back", async () => {
    const callId = randomUUID();
    const steps: KernelStep[] = [
      {
        type: "tool",
        call: {
          id: callId,
          name: "search.find",
          group: "search",
          arguments: { query: "scrapyard" },
        },
      },
      {
        type: "final",
        content: "found one durable control plane",
        artifact: { matched: true },
      },
    ];
    const model: StepModel = {
      async next(turn) {
        expect(turn.systemPrompt).toBe("stable-prefix");
        const step = steps.shift();
        if (!step) {
          throw new Error("unexpected extra step");
        }
        return step;
      },
    };
    const tools: ToolExecutor = {
      has: (name) => name === "search.find",
      execute: async (call) => ({ query: call.arguments.query, files: ["README.md"] }),
    };
    const result = await new MicroKernel(model, tools).run({
      sessionId: randomUUID(),
      agentRunId: randomUUID(),
      objective: "find the harness",
      systemPrompt: "stable-prefix",
      artifacts: {},
    });
    expect(result.steps).toBe(2);
    expect(result.content).toContain("durable");
    expect(result.observations).toEqual([
      expect.objectContaining({ ok: true, callId, name: "search.find" }),
    ]);
  });
});
