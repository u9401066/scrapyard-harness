import { randomUUID } from "node:crypto";
import type { KernelFailure, KernelStep } from "@scrapyard/protocol";
import { describe, expect, it } from "vitest";
import { MicroKernel, type StepModel, type ToolExecutor } from "../src/index.js";

describe("MicroKernel", () => {
  const turn = {
    sessionId: randomUUID(),
    agentRunId: randomUUID(),
    objective: "private objective",
    systemPrompt: "private prompt",
    artifacts: {},
  };
  it("[assembly.receipt] never retries a successful tool when saving its receipt fails", async () => {
    let invoked = 0;
    const failures: KernelFailure[] = [];
    const kernel = new MicroKernel(
      {
        async next() {
          return { type: "tool", call };
        },
      },
      {
        has: () => true,
        async execute() {
          invoked++;
          return "private output";
        },
      },
      {
        onToolSuccess: (tool) => {
          expect(tool).toBe("apply_patch");
          throw new Error("storage");
        },
        onFailure: (f) => {
          failures.push(f);
        },
      },
    );
    await expect(kernel.run(turn)).rejects.toThrow("storage");
    expect(invoked).toBe(1);
    expect(failures).toEqual([]);
  });
  const call = {
    id: randomUUID(),
    name: "apply_patch",
    group: "filesystem" as const,
    arguments: { text: "private input" },
  };

  it("keeps the first write receipt and stops the rest of a cancelled batch", async () => {
    const c = new AbortController();
    const seen: string[] = [];
    const kernel = new MicroKernel(
      {
        async next() {
          return { type: "tool", call, calls: [call, { ...call, id: randomUUID() }] };
        },
      },
      {
        has: () => true,
        async execute() {
          seen.push("write");
          return "ok";
        },
      },
      {
        signal: c.signal,
        onToolSuccess: () => {
          seen.push("receipt");
          c.abort();
        },
        onFailure: (f) => {
          seen.push(f.kind);
        },
      },
    );
    await expect(kernel.run(turn)).rejects.toThrow("aborted");
    expect(seen).toEqual(["write", "receipt", "aborted"]);
  });
  it("keeps each failed attempt even when the loop recovers and returns a final answer", async () => {
    const failures: KernelFailure[] = [];
    const tasks: KernelStep[] = [
      { type: "tool", call: { ...call, name: "private unknown name" } },
      { type: "tool", call },
      { type: "tool", call },
      { type: "final", content: "done", artifact: null },
    ];
    const kernel = new MicroKernel(
      {
        async next() {
          return tasks.shift()!;
        },
      },
      {
        has: (name) => name === call.name,
        async execute() {
          throw new Error("private exception");
        },
      },
      {
        maxSteps: 4,
        doomLoopThreshold: 1,
        onFailure: (e) => {
          failures.push(e);
        },
      },
    );
    const result = await kernel.run(turn);
    expect(result.steps).toBe(4);
    expect(failures).toEqual([
      { kind: "unavailable", step: 1, limit: 4, tool: null, priorFailures: 0 },
      { kind: "tool-error", step: 2, limit: 4, tool: "apply_patch", priorFailures: 0 },
      { kind: "repeat-blocked", step: 3, limit: 4, tool: "apply_patch", priorFailures: 1 },
    ]);
    expect(JSON.stringify(failures)).not.toContain("private");
  });

  it("records exhaustion separately from a successful tool result and propagates evidence failures", async () => {
    const failures: KernelFailure[] = [];
    const model: StepModel = {
      async next() {
        return { type: "tool", call };
      },
    };
    const tools = {
      has: () => true,
      async execute() {
        return "private output";
      },
    };
    await expect(
      new MicroKernel(model, tools, {
        maxSteps: 1,
        onFailure: (e) => {
          failures.push(e);
        },
      }).run(turn),
    ).rejects.toThrow(/exceeded/);
    expect(failures).toEqual([
      { kind: "step-limit", step: 1, limit: 1, tool: null, priorFailures: 0 },
    ]);
    await expect(
      new MicroKernel(
        model,
        { ...tools, has: () => false },
        {
          onFailure() {
            throw new Error("evidence write failed");
          },
        },
      ).run(turn),
    ).rejects.toThrow("evidence write failed");
  });

  it("classifies cancellation, model and validation errors without changing the original exception", async () => {
    const failures: KernelFailure[] = [];
    const error = new Error("private provider response");
    const tools = { has: () => false, async execute() {} };
    const options = {
      onFailure: (e: KernelFailure) => {
        failures.push(e);
      },
    };
    const model: StepModel = {
      async next() {
        throw error;
      },
    };
    await expect(new MicroKernel(model, tools, options).run(turn)).rejects.toBe(error);
    await expect(
      new MicroKernel(model, tools, { ...options, signal: AbortSignal.abort() }).run(turn),
    ).rejects.toThrow(/aborted/);
    await expect(
      new MicroKernel(
        {
          ...model,
          async next() {
            return { type: "tool", call: { ...call, id: "not-a-uuid" } };
          },
        },
        tools,
        options,
      ).run(turn),
    ).rejects.toThrow();
    expect(failures.map((e) => e.kind)).toEqual(["model-error", "aborted", "invalid-step"]);
    expect(JSON.stringify(failures)).not.toContain("private");
  });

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
