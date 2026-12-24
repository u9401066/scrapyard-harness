// SPDX-License-Identifier: Apache-2.0
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { presentImprovement } from "@scrapyard/client/presentation";
import {
  applyPatchInputSchema,
  readFileInputSchema,
  readSymbolInputSchema,
} from "@scrapyard/protocol";
import { expect, it } from "vitest";
import { z } from "zod";
import { improvementFixture } from "../../client/tests/improvement-fixture.js";
import { discoveryRequest, explicitSkip } from "../src/model/discovery.js";
import { draftTools } from "../src/model/draft-tools.js";
import { readProgress } from "../src/persistence/improvement-feed.js";
import { fixtureWorkspace } from "./helpers.js";

it("[improvement.contract] constrains only the small proposal, including an explicit abstention on the selected model", () => {
  const original = {
    model: "local-test",
    seed: 3,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: "worker" },
      { role: "user", content: "fixture" },
    ],
  };
  const saved = structuredClone(original);
  for (const lane of ["ds1214", "inkling"] as const) {
    const req = discoveryRequest(original, lane, 11200);
    expect(req).toMatchObject({
      model: original.model,
      seed: 3,
      max_tokens: 2800,
      response_format: { type: "json_schema", json_schema: { strict: true } },
    });
    expect(req.messages[1]).toEqual(saved.messages[1]);
    expect(discoveryRequest(original, lane, 745).max_tokens).toBe(745);
    const schema = req.response_format as {
      json_schema?: { schema: { anyOf: Record<string, unknown>[] } };
    };
    const options = schema.json_schema!.schema.anyOf;
    expect(options[0]).toMatchObject({
      additionalProperties: false,
      properties: lane === "ds1214" ? { decision: { enum: ["skip"] } } : {},
    });
    expect(options[1]).toMatchObject({
      required: ["title", "example", "expected", "change"],
      additionalProperties: false,
      properties: { title: { maxLength: 85 }, change: { maxLength: 260 } },
    });
    expect(JSON.stringify(options)).not.toContain("pattern");
  }
  expect(original).toEqual(saved);
  expect(discoveryRequest(original, "glimmer", 4000)).toEqual({ ...original, max_tokens: 4000 });
  expect(() => discoveryRequest(original, "ds1214", 0)).toThrow();
  expect(() => discoveryRequest({ ...original, messages: [] }, "inkling", 800)).toThrow();
  expect(explicitSkip({ decision: "skip" }, "ds1214")).toBe(true);
  expect(explicitSkip({ decision: "skip" }, "inkling")).toBe(false);
  for (const v of [
    null,
    {},
    ["skip"],
    { decision: true },
    { decision: "skip", example: "test" },
    { decision: "skip " },
    { decision: "skip", tool_calls: [] },
  ]) {
    expect(explicitSkip(v, "ds1214")).toBe(false);
  }
});

it("[improvement.pinned] projects only existing pinned tools and rejects mismatched schemas without rewriting arguments", () => {
  const file = "src/fixture.ts";
  const schema = (s: z.ZodType) => z.toJSONSchema(s) as Record<string, unknown>;
  const tools = [
    { name: "filesystem.read_file", inputSchema: schema(readFileInputSchema) },
    { name: "code_search.read_symbol", inputSchema: schema(readSymbolInputSchema) },
    { name: "apply_patch", inputSchema: schema(applyPatchInputSchema) },
    { name: "git.diff", inputSchema: { type: "object", properties: {} } },
  ].map((t) => ({
    ...t,
    group: "filesystem",
    readOnly: t.name !== "apply_patch",
    description: "test",
  }));
  const saved = structuredClone(tools);
  const coder = draftTools("coder", tools.slice(0, 3), file);
  expect(coder[0]!.inputSchema).toMatchObject({
    properties: { path: { enum: [file] } },
    additionalProperties: false,
  });
  expect(coder[0]!.inputSchema.properties).not.toHaveProperty("query");
  expect(coder[1]!.inputSchema.properties).toMatchObject({ filePath: { enum: [file] } });
  expect(coder[2]!.inputSchema).toMatchObject({
    properties: { action: { enum: ["update"] }, filePath: { enum: [file] } },
    required: expect.arrayContaining(["patch", "filePath"]),
  });
  const source = {
    name: "filesystem.read_file",
    callId: "a",
    arguments: { path: file },
    ok: true,
    output: "one line",
  };
  const names = (observations: Parameters<typeof draftTools>[3]) =>
    draftTools("coder", tools.slice(0, 3), file, observations).map((t) => t.name);
  expect(names([])).toEqual(["filesystem.read_file"]);
  expect(names([source])).toEqual(["apply_patch"]);
  expect(coder[2]!.inputSchema.properties).not.toHaveProperty("targetSymbol");
  for (const first of [
    { ...source, ok: false },
    { ...source, output: { truncated: true } },
    { ...source, output: "x".repeat(8001) },
    { ...source, arguments: { path: "other.ts" } },
  ])
    expect(names([first])).toHaveLength(3);
  expect(names([source, source])).toHaveLength(3);
  const viewer = draftTools(
    "verifier",
    tools.filter((t) => t.readOnly),
    file,
  );
  expect(viewer.at(-1)?.inputSchema).toMatchObject({ properties: {}, additionalProperties: false });
  expect(tools).toEqual(saved);
  expect(draftTools("coder", [], file)).toEqual([]);
  for (const f of [
    "../../other.ts",
    "/tmp/other.ts",
    ".env",
    "node_modules/file.ts",
    "foo\nbar.ts",
  ])
    expect(() => draftTools("coder", tools.slice(0, 1), f)).toThrow();
  for (const role of ["coder", "verifier"] as const)
    expect(() => draftTools(role, tools, file)).toThrow();
  for (const inputSchema of [
    {},
    { type: "object", properties: { path: { type: "string", enum: ["other.ts"] } } },
  ])
    expect(() => draftTools("coder", [{ ...tools[0]!, inputSchema }], file)).toThrow();
  expect(() => draftTools("coder", [{ ...tools[0]!, name: "terminal.exec" }], file)).toThrow();
});

it("[improvement.outcomes] reports only stable scope codes and separates decisions, drafts, and tested behavior", async () => {
  const f = await fixtureWorkspace();
  try {
    const root = join(f.root, "quality"),
      dir = join(root, "runs"),
      now = Date.now();
    const { progress } = improvementFixture(now);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(root, "status.json"),
      JSON.stringify({
        checked: now,
        state: "safety-stop",
        total: 46,
        controlRuns: 0,
        proposalCount: 2,
        directions: [],
      }),
    );
    const rows = [
      { status: "scope", scopeCategory: "read-target" },
      { status: "scope", scopeCategory: "private-material" },
      {
        status: "draft",
        scopeCategory: "read-target",
        grade: { behaviorTested: true, behaviorResult: "failed" },
      },
      {
        kind: "control",
        status: "exact",
        grade: { behaviorTested: true, behaviorResult: "passed" },
      },
      { kind: "draft", status: "running", ended: undefined },
      { kind: "discovery", status: "invalid", rejection: "control", truncated: 2 },
      { kind: "discovery", status: "skip" },
      { kind: "discovery", status: "proposed" },
      {
        kind: "candidate",
        status: "exact",
        grade: { behaviorTested: true, behaviorResult: "passed" },
      },
    ];
    for (const [i, data] of rows.entries()) {
      const started = now - i - 20;
      await writeFile(
        join(dir, started + ".json"),
        JSON.stringify({
          ...progress.runs[0],
          taskStatus: "other",
          started,
          ended: now,
          raw: "private-material",
          ...data,
        }),
      );
    }
    const feed = readProgress(root, now);
    expect(feed.runs).toHaveLength(rows.length);
    expect(JSON.stringify(feed)).not.toContain("private-material");
    expect(feed.runs.map((r) => r.scopeCategory).filter(Boolean)).toEqual(["read-target"]);
    const view = presentImprovement(feed);
    expect(view.details[0]?.reason).toContain("已攔下讀取");
    expect(view.details[1]?.reason).not.toContain("已攔下讀取");
    expect(view.quality?.metrics.map((m) => m.value)).toEqual(["1/3", "1/3", "1/2"]);
    expect(view.quality?.issues).toBe("拒收 1 · 截斷 2 次 · 逾時 0 · 越界 2");
    expect(presentImprovement({ ...feed, runs: [] }).quality).toBeUndefined();
  } finally {
    await f.cleanup();
  }
});
