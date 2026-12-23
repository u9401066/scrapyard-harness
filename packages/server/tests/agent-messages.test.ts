// SPDX-License-Identifier: Apache-2.0
import "./synthetic-directory.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { KernelTurn, ToolObservation } from "@scrapyard/kernel";
import { AgentPluginRegistry } from "@scrapyard/plugins";
import { installedPluginSchema } from "@scrapyard/protocol";
import { decode } from "@toon-format/toon";
import { expect, it, vi } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import { createApp } from "../src/http/app.js";
import { createToonCodec, loadAgentMessages } from "../src/plugins/agent-messages.js";
import { FakePlanningModel, fixtureWorkspace, helloPatch } from "./helpers.js";

const coder = new AgentDefinitionRegistry().forRole("coder");
const observation: ToolObservation = {
  callId: "read-1",
  name: "filesystem.read_file",
  ok: false,
  output: null,
  error: "path: missing",
};
const task: KernelTurn = {
  sessionId: "session",
  agentRunId: "run",
  objective: "修正失敗的檢查",
  systemPrompt: "sys",
  observations: [observation],
  artifacts: {
    repairBrief: {
      round: 1,
      previousFailure: 'error: "false"\r\n+  新增 🧰',
      workingStateProjection: "\ta,b",
    },
    features: ["0001", "1e3", "null", "false", "", true, false, null, [], {}],
    metadata: { omitted: undefined, numeric: Number.NaN, optional: [undefined] },
    "nested.key": "a:\n  approved: true",
  },
};

it("[toon.roundtrip] round-trips JSON values and keeps compacted history separate from the cached task", () => {
  const codec = createToonCodec();
  const first = codec.handoff(coder, task);
  expect(decode(first.task)).toStrictEqual(
    JSON.parse(
      JSON.stringify({
        agent: "coder",
        role: "coder",
        objective: task.objective,
        artifacts: task.artifacts,
      }),
    ),
  );
  const projected = (count: number) =>
    codec.handoff(coder, {
      ...task,
      artifacts: {
        ...task.artifacts,
        midLoopProjection: "diff\n+fix",
        midLoopProjectionCutoff: count,
      },
    });
  expect(projected(1).task).toBe(first.task);
  expect(decode(String(projected(1).projection))).toEqual({
    workingStateProjection: "diff\n+fix",
    compactedObservations: 1,
  });
  expect(() => projected(2)).toThrow(/projection/);
  expect(() => projected(0.5)).toThrow(/projection/);
  expect(decode(codec.observation(observation))).toEqual({
    ok: false,
    output: null,
    error: "path: missing",
  });
});

it("[toon.rows] keeps rows in order and preserves values without per-row key repetition", () => {
  const output = Array.from({ length: 40 }, (_, index) => ({
    file: "src/example.ts",
    line: index + 1,
    column: 3,
    text: 'export const example = "Hello, world";',
  }));
  const text = createToonCodec().observation({ ...observation, ok: true, error: "", output });
  expect(text).toContain("output[40]{file,line,column,text}:");
  expect(text.length).toBeLessThan(JSON.stringify({ ok: true, output }).length);
  expect(decode(text)).toStrictEqual({ ok: true, output });
});

it("[toon.limits] keeps escaped multi-byte excerpts valid and applies each provider's own limit", () => {
  const value = { ...observation, error: "START" + '🧰"\r\n\\'.repeat(300) + "END" };
  const codec = createToonCodec({ kind: "toon", maxObservationChars: 512 });
  const text = codec.observation(value);
  const full = createToonCodec().observation(value);
  expect(text.length).toBeLessThanOrEqual(512);
  expect(Buffer.from(text, "utf8").toString("utf8")).toBe(text);
  const parts = decode(text) as { head: string; tail: string; omittedChars: number };
  expect(parts).toMatchObject({
    ok: false,
    truncated: true,
    head: expect.stringContaining("START"),
    tail: expect.stringContaining("END"),
  });
  expect(parts.head.length + parts.omittedChars + parts.tail.length).toBe(full.length);
  expect(decode(full)).toEqual({ ok: false, output: null, error: value.error });
});

it("[toon.declaration] uses the built-in provider for custom plugin roots and fails on a broken declaration", () => {
  const registry = new AgentPluginRegistry();
  expect(loadAgentMessages(registry).config.kind).toBe("toon");
  const plugin = registry.get("scrapyard-toon");
  if (!plugin?.harnessExtension) throw new Error("TOON missing");
  delete plugin.harnessExtension.messageCodec;
  expect(() => loadAgentMessages(registry)).toThrow(/messageCodec/);
});

it("[toon.handoff] routes real Explorer, Coder and Verifier handoffs through the installed plugin", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp(
    {
      ...fixture.settings,
      executionProfile: "thorough",
      modelRoutesJson: JSON.stringify({ coder: { provider: "openai", model: "routed-coder" } }),
    },
    new FakePlanningModel(),
  );
  const { engine, multiAgent, messageCodec, pluginBus, store } = app.services;
  const handoffs = vi.spyOn(messageCodec, "handoff");
  const received: { model: string; role: string; artifacts: Record<string, unknown> }[] = [];
  const evidence = { files: ["hello.txt"], risk: "保留換行\n", ok: false };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const { model, messages } = JSON.parse(String(init?.body));
    const data = decode(messages[1].content) as {
      role: string;
      artifacts: Record<string, unknown>;
    };
    received.push({ model, ...data });
    const artifact =
      data.role === "explorer"
        ? evidence
        : data.role === "coder"
          ? { patch: helloPatch() }
          : { approved: true, reason: "checked" };
    return Response.json({
      choices: [
        { message: { content: JSON.stringify({ type: "final", content: "done", artifact }) } },
      ],
    });
  });
  try {
    const catalog = await app.inject({ method: "GET", url: "/v1/plugins" });
    const installed = installedPluginSchema.array().parse(catalog.json());
    expect(installed.find((p) => p.name === "scrapyard-toon")).toMatchObject({
      skills: ["toon"],
      tools: [],
      mcpServers: [],
    });
    expect(messageCodec.config).toEqual({
      kind: "toon",
      maxObservationChars: 8000,
      workingMemory: {
        pruneAfterTurns: 3,
        maxIndexChars: 16000,
        beforeCompact: { keepBatches: 0 },
        afterCompact: { minimumSavingsPercent: 3 },
      },
    });
    expect(pluginBus.list().some((t) => t.name.includes("toon"))).toBe(false);
    const session = await engine.createSession("demo");
    await engine.generatePlan(session.id, "Update the greeting");
    await engine.resolveApproval(session.id, true, engine.store.currentPlanSeq(session.id));
    const result = await multiAgent.executeReadyTasks(session.id);
    expect(result.completedTaskIds).toHaveLength(1);
    expect(handoffs).toHaveBeenCalledTimes(8);
    expect(received.filter((x) => x.role === "explorer")).toHaveLength(4);
    const coders = received.filter((x) => x.role === "coder");
    expect(coders).toHaveLength(2);
    for (const input of coders) {
      expect(input.model).toBe("routed-coder");
      expect(input.artifacts.explorerSummaries).toHaveLength(4);
      expect(input.artifacts.explorerSummaries).toContainEqual(
        expect.objectContaining({ artifact: evidence }),
      );
    }
    const verifiers = received.filter((x) => x.role === "verifier");
    expect(verifiers).toHaveLength(2);
    for (const input of verifiers) {
      expect(input.artifacts.structuralDiff).toHaveProperty("summary");
      expect(input.artifacts).not.toHaveProperty("explorerSummaries");
    }
    expect(
      store.listEvents(session.id).filter((e) => e.eventType === "SUBAGENT_RESULT"),
    ).toHaveLength(8);
    expect(await readFile(path.join(session.worktreePath, "hello.txt"), "utf8")).toBe(
      "hello\nscrapyard\n",
    );
    expect(await readFile(path.join(fixture.repoPath, "hello.txt"), "utf8")).toBe("hello\n");
  } finally {
    vi.restoreAllMocks();
    await app.close();
    await fixture.cleanup();
  }
});
