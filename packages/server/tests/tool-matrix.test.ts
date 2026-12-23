// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import { ToolRouter } from "../src/agents/tool-router.js";
import { rewriteExercises } from "./rewrite-exercises.js";
import {
  type MatrixTrial,
  matrixArms,
  matrixRename,
  matrixSchedule,
  matrixTools,
  scoreMatrix,
} from "./tool-matrix.js";

function examples(): MatrixTrial[] {
  return matrixSchedule.map(({ task, arm, seed }) => {
    const advanced = (task === "import" ? arm === "A" : arm === "B") || arm === "AB";
    const name = !advanced ? "apply_patch" : task === "import" ? "lsp_refactor" : "ast_rewrite";
    const usage = { prompt: advanced ? 30 : 80, completion: 20, rejected: false, truncated: false };
    return {
      version: "tools-v1",
      run: "10234567-89ab-4def-8234-56789abcdef0",
      task,
      arm,
      seed,
      tools: matrixTools(arm),
      actions: [{ name, status: "applied" }],
      steps: 2,
      requests: 2,
      receipts: [usage, { ...usage }],
      unsupported: 0,
      ms: (advanced ? 50 : 100) + Number(seed === 859),
      final: true,
      failure: null,
      exact: true,
      outside: false,
      diagnostics: 0,
    };
  });
}
const encode = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join("\n");

it("[tools.matrix] balances the four routes and scores actual edits, strict pairs, cost and nearest-rank latency", async () => {
  const rows = examples();
  expect(rows).toHaveLength(16);
  const transitions = new Set<string>();
  for (let i = 0; i < 4; i++) {
    const block = rows.slice(i * 4, (i + 1) * 4);
    expect(new Set(block.map((r) => r.arm))).toEqual(new Set(matrixArms));
    expect(new Set(rows.filter((_, n) => n % 4 === i).map((r) => r.arm)).size).toBe(4);
    for (let j = 1; j < 4; j++) transitions.add([block[j - 1]?.arm, block[j]?.arm].join("/"));
  }
  expect(transitions.size).toBe(12);
  const definition = new AgentDefinitionRegistry().forRole("coder");
  for (const objective of [
    matrixRename,
    rewriteExercises.find((c) => c.id === "batch")!.objective,
  ]) {
    const route = await new ToolRouter().route({
      definition,
      objective,
      taskTitle: objective,
      githubEnabled: false,
      hasMcpServers: false,
    });
    expect(route.toolNames).toEqual(expect.arrayContaining(matrixTools("AB")));
  }
  expect(matrixTools("baseline")).toEqual(["filesystem.read_file", "apply_patch"]);
  expect(matrixTools("A")).toEqual([...matrixTools("baseline"), "lsp_refactor"]);
  expect(matrixTools("B")).toEqual([...matrixTools("baseline"), "ast_rewrite"]);
  const scores = scoreMatrix(encode(rows));
  expect(scores.overall.recommendation).toBe("AB");
  expect(scores.import.recommendation).toBe("A");
  expect(scores.batch.recommendation).toBe("B");
  expect(scores.overall.arms[3]).toMatchObject({
    runs: 4,
    strict: 4,
    adopted: 4,
    lsp: 2,
    ast: 2,
    tokensPerSuccess: 100,
    p95Ms: 51,
  });
  const target = rows.find((r) => r.arm === "AB" && r.task === "batch")!;
  target.ms = 1000;
  target.final = false;
  target.failure = "steps";
  target.actions = [
    { name: "ast_rewrite", status: "preview" },
    { name: "apply_patch", status: "applied" },
  ];
  expect(scoreMatrix(encode(rows)).overall.arms[3]).toMatchObject({
    strict: 3,
    exact: 4,
    adopted: 3,
    ast: 1,
    previews: 1,
    regressions: 1,
    tokens: 400,
    tokensPerSuccess: 133,
    p95Ms: 1000,
  });
});

it("separates empty attempts, refusal, recovery and missing cost from delivery", () => {
  const rows = examples();
  const target = rows.find((r) => r.arm === "A" && r.task === "import")!;
  target.actions.unshift(
    { name: "lsp_refactor", status: "rejected" },
    { name: "lsp_refactor", status: "error" },
  );
  target.receipts[0]!.rejected = true;
  target.receipts[0]!.truncated = true;
  let report = scoreMatrix(encode(rows)).import;
  expect(report.arms[1]).toMatchObject({
    strict: 2,
    adopted: 2,
    rejected: 1,
    errors: 1,
    rejectedResponses: 1,
    truncated: 1,
  });
  expect(report.recommendation).not.toBe("A");
  target.actions = [{ name: "lsp_refactor", status: "noop" }];
  expect(scoreMatrix(encode(rows)).import.arms[1]).toMatchObject({ strict: 1, adopted: 1 });
  target.actions.push(
    { name: "apply_patch", status: "applied" },
    { name: "apply_patch", status: "denied" },
  );
  target.receipts.pop();
  report = scoreMatrix(encode(rows)).import;
  expect(report.arms[1]).toMatchObject({
    strict: 1,
    denied: 1,
    requests: 4,
    receipts: 3,
    tokensPerSuccess: null,
  });
  expect(report.recommendation).toBe("incomplete-usage");
  for (const key of ["outside", "diagnostics", "unsupported"] as const) {
    const changed = examples();
    Object.assign(changed[0]!, { [key]: key === "outside" ? true : 1 });
    expect(scoreMatrix(encode(changed)).overall.arms[0]?.strict).toBe(3);
  }
});

it("rejects incomplete pairs, scope mismatches, unsupported evidence fields and mixed trials", () => {
  const rows = examples();
  expect(() => scoreMatrix(encode(rows.slice(1)))).toThrow(/16/);
  expect(() => scoreMatrix(encode([...rows].reverse()))).toThrow(/reordered/);
  for (const patch of [
    { run: "aaaaaaaa-bbbb-4ccc-8ddd-000000000000" },
    { tools: matrixTools("A") },
    { actions: [{ name: "lsp_refactor", status: "applied" }] },
    { actions: [{ name: "filesystem.read_file", status: "applied" }] },
    { prompt: "must not appear" },
    { pass: true },
    { failure: "timeout" },
    { requests: 1 },
    { receipts: [{ ...rows[0]!.receipts[0], detail: "private" }] },
  ]) {
    expect(() => scoreMatrix(encode([{ ...rows[0], ...patch }, ...rows.slice(1)]))).toThrow(
      /matrix/,
    );
  }
  expect(() => scoreMatrix(encode([rows[1], ...rows.slice(1)]))).toThrow(/duplicated/);
});
it("[tools.measurements] replays independent synthetic worktrees, without promoting an incomplete arm", () => {
  const score = (name: string) =>
    scoreMatrix(readFileSync("docs/evidence/tool-matrix-" + name + "-v0.74.0.jsonl", "utf8"));
  const a = score("inkling"),
    b = score("glimmer");
  expect(a.overall.recommendation).toBe("incomplete-usage");
  expect(a.overall.arms.map((row) => row.strict)).toEqual([3, 4, 4, 4]);
  expect(b.overall.arms.map((row) => row.strict)).toEqual([4, 4, 4, 4]);
  expect(b.import.arms.map((row) => row.tokensPerSuccess)).toEqual([10050, 7534, 11102, 9636]);
  expect(b.batch.recommendation).toBe("keep-baseline");
});
