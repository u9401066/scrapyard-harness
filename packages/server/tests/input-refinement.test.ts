// SPDX-License-Identifier: Apache-2.0
import "./synthetic-directory.js";
import type { ToolObservation } from "@scrapyard/kernel";
import { decode } from "@toon-format/toon";
import { expect, it, vi } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import {
  correctionWriter,
  projectInputs,
  refineEvidenceCards,
  refineHandoff,
  refineRepeatedReads,
  VisibleInputIndex,
} from "../src/context/input-refinement.js";
import { OpenAICompatiblePlanningModel } from "../src/model/openai.js";
import { createToonCodec } from "../src/plugins/agent-messages.js";
import { createPlan } from "./helpers.js";

const codec = createToonCodec();
const text = "Unchanged fixture text ".repeat(24);
function read(callId: string, fields: Partial<ToolObservation> = {}): ToolObservation {
  return {
    callId,
    name: "filesystem.read_file",
    ok: true,
    arguments: { path: "a.ts" },
    output: text,
    ...fields,
  };
}
it("[input.visible] isolates scopes, projections, changed versions and parallel tool receipts", () => {
  const index = new VisibleInputIndex();
  expect(index.first("a", "x", "")).toBeUndefined();
  expect(index.first("a", "x", "2")).toBe("");
  expect(index.first("b", "x", "2")).toBeUndefined();
  expect(new VisibleInputIndex().first("a", "x", "3")).toBeUndefined();
  const raw = [
    read("a"),
    read("b", { stepIndex: 1 }),
    read("c", { stepIndex: 1, output: text + "!" }),
    read("d", { arguments: { path: "b.ts" } }),
    read("e"),
  ];
  const copy = structuredClone(raw);
  const view = refineRepeatedReads(raw, 0, codec);
  expect(view.references).toBe(2);
  expect(view.observations[1]).toEqual({ ...raw[1], output: { sameResultAsToolCall: "a" } });
  expect(view.observations.slice(2, 4)).toEqual(copy.slice(2, 4));
  expect(refineRepeatedReads(raw, 1, codec).observations[4]?.output).toEqual({
    sameResultAsToolCall: "b",
  });
  expect(refineRepeatedReads(raw, 2, codec).observations[4]).toEqual(raw[4]);
  expect(raw).toEqual(copy);
  for (const fields of [
    { ok: false, error: "failed" },
    { name: "apply_patch" },
    { name: "mcp.call" },
    { arguments: { path: "evidence://citation" } },
    { output: text.repeat(30) },
    { output: { uri: "partial", excerpt: text } },
    { output: { truncated: true, text } },
    { output: "ok" },
  ]) {
    const pair = [read("r1", fields), read("r2", fields)];
    expect(refineRepeatedReads(pair, 0, codec)).toEqual({ references: 0, observations: pair });
  }
});
it("[input.logs] retains each status and never references failed, partial or changed output", () => {
  const terminal = (id: string, exitCode = 0, stderr = "", timedOut = false) =>
    read(id, {
      name: "terminal.exec",
      arguments: { command: "fixture" },
      output: { exitCode, stderr, stdout: text, timedOut },
    });
  const pair = [terminal("1"), terminal("2")];
  expect(refineRepeatedReads(pair, 0, codec).observations[1]).toEqual({
    ...pair[1],
    output: { exitCode: 0, stderr: "", timedOut: false, stdout: { sameStdoutAsToolCall: "1" } },
  });
  for (const item of [terminal("a", 1), terminal("a", 0, "warning"), terminal("a", 0, "", true)]) {
    expect(refineRepeatedReads([item, { ...item, callId: "b" }], 0, codec).references).toBe(0);
  }
});
it("[input.handoff] retains every report, author and different fact while sharing large identical fields in TOON", () => {
  const agent = new AgentDefinitionRegistry().forRole("coder");
  const explorerSummaries = ["a", "b", "c"].map((agentRunId) => ({
    agentRunId,
    content: text,
    artifact: { fact: agentRunId === "c" ? text + "!" : text },
  }));
  const turn = {
    sessionId: "s",
    agentRunId: "r",
    objective: "task",
    systemPrompt: "sys",
    observations: [],
    artifacts: refineHandoff({ taskTitle: "task", explorerSummaries }),
  };
  const encoded = codec.handoff(agent, turn).task;
  expect(codec.handoff(agent, turn).task).toBe(encoded);
  expect(decode(encoded)).toMatchObject({
    objective: "task",
    artifacts: {
      explorerSummaries: [
        explorerSummaries[0],
        { agentRunId: "b", contentRef: { agentRunId: "a" }, artifactRef: { agentRunId: "a" } },
        { agentRunId: "c", contentRef: { agentRunId: "a" }, artifact: { fact: text + "!" } },
      ],
    },
  });
  expect(encoded).not.toContain("taskTitle");
  expect(explorerSummaries[1]?.content).toBe(text);
});
it("[input.retry] keeps real user turns and sends an identical failed plan and correction once", async () => {
  const messages = [
    { role: "user", content: "repeat" },
    { role: "user", content: "repeat" },
  ];
  const correct = correctionWriter(messages);
  correct({ role: "user", content: "repeat" });
  correct({ role: "user", content: "repeat" });
  expect(messages).toHaveLength(3);
  const requests: string[][] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
    requests.push(messages.map((m) => m.content));
    const content = requests.length < 3 ? "invalid-fixture" : JSON.stringify(createPlan());
    return Response.json({ choices: [{ message: { content } }] });
  });
  try {
    const planner = new OpenAICompatiblePlanningModel("http://127.0.0.1:1/v1", "fixture", "", 10);
    await planner.generatePlan("objective", "inventory");
    expect(requests.map((m) => m.length)).toEqual([2, 4, 4]);
    expect(requests[1]).toEqual(requests[2]);
  } finally {
    vi.restoreAllMocks();
  }
});

it("[input.cards] keeps all recall locations and never points outside the selected evidence", () => {
  const cards = [1, 2, 3, 4].map((index) => ({
    index,
    uri: `evidence://${index}`,
    tool: "filesystem.read_file",
    ok: true,
    finding: text,
  }));
  const identity = (i: number) => (i === 4 ? "changed" : "same");
  const projected = refineEvidenceCards(cards.slice(1), identity);
  expect(projected[0]).toEqual(cards[1]);
  expect(projected[1]).toMatchObject({ index: 3, uri: "evidence://3", sameFindingAsIndex: 2 });
  expect(projected[1]).not.toHaveProperty("finding");
  expect(projected[2]).toEqual(cards[3]);
  expect(cards[2]?.finding).toBe(text);
});

it("[input.adapter] adds a source through a typed rule and preserves unknown input and ordered repeats", () => {
  type Row = { kind: string; scope: string; label: string; body: string };
  const rows: Row[] = ["notice", "notice", "human", "notice"].map((kind, i) => ({
    kind,
    scope: i === 3 ? "other" : "local",
    label: String(i),
    body: "duplicate",
  }));
  const result = projectInputs(rows, {
    identify: (row) =>
      row.kind === "notice"
        ? { scope: row.scope, identity: row.body, locator: row.label }
        : undefined,
    repeat: (row, first) => ({ ...row, body: `see ${first}` }),
  });
  expect(result.references).toBe(1);
  expect(result.items.map((row) => row.body)).toEqual([
    "duplicate",
    "see 0",
    "duplicate",
    "duplicate",
  ]);
  expect(rows.every((row) => row.body === "duplicate")).toBe(true);
  expect(
    refineRepeatedReads([read("a"), read("b")], 0, codec, { sources: ["logs"] }).references,
  ).toBe(0);
  expect(
    refineRepeatedReads([read("a"), read("b")], 0, codec, { min_repeat_chars: 800 }).references,
  ).toBe(0);
});
