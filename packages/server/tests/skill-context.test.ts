// SPDX-License-Identifier: Apache-2.0
import "./synthetic-directory.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ToolObservation } from "@scrapyard/kernel";
import { decode } from "@toon-format/toon";
import { execa } from "execa";
import { expect, it, vi } from "vitest";
import { contextBudget, estimateTokens } from "../src/context/budget.js";
import { projectEvidenceOutput } from "../src/context/evidence.js";
import {
  modelSkillCatalog,
  refineSkillObservations,
  withoutSkillHints,
} from "../src/context/skill-context.js";
import { createApp } from "../src/http/app.js";
import { createToonCodec, encodeContext } from "../src/plugins/agent-messages.js";
import { activatedSkillText } from "../src/skills/activation.js";
import { FakePlanningModel, fixtureWorkspace, helloPatch } from "./helpers.js";

const skill = {
  name: "fixture-audit",
  source: "project",
  description: "catalog-marker",
  instructions: "body-marker",
};
const observation = (callId: string, values: Partial<typeof skill> = {}): ToolObservation => ({
  name: "skills.activate",
  callId,
  ok: true,
  arguments: { name: skill.name },
  output: { ...skill, ...values },
});
it("[skills.visible] refers only to a complete version still present in this request", () => {
  const codec = createToonCodec();
  const raw = [
    observation("a"),
    observation("b"),
    observation("c", { source: "other" }),
    observation("d", { instructions: "changed" }),
    observation("e"),
  ];
  const copy = structuredClone(raw);
  const view = (cut: number) => refineSkillObservations(raw, cut, {}, new Set(), codec);
  expect(view(0)[1]).toMatchObject({
    callId: "b",
    arguments: { name: skill.name },
    output: { instructionsRef: { toolCallId: "a" } },
  });
  expect(view(0).slice(2, 4)).toEqual(copy.slice(2, 4));
  expect(view(1)[1]).toEqual(copy[1]);
  expect(view(1)[4]?.output).toMatchObject({ instructionsRef: { toolCallId: "b" } });
  expect(view(4)[4]).toEqual(copy[4]);
  expect(raw).toStrictEqual(copy);
  const failed = { ...observation("failed"), ok: false, error: "failed" };
  const huge = { instructions: "x".repeat(9000) };
  const unsafe = [
    failed,
    observation("next"),
    observation("big", huge),
    observation("again", huge),
  ];
  expect(refineSkillObservations(unsafe, 0, {}, new Set(), codec)).toEqual(unsafe);
  expect(projectEvidenceOutput(observation("evidence"))).toBeUndefined();
});

it("[skills.directory] keeps selectable names and a stable bounded prefix without locations", () => {
  const entries = Array.from({ length: 70 }, (_, i) => ({
    name: `s${i}`,
    source: "project",
    location: "private-location",
    description: "測試".repeat(28),
  }));
  const budget = contextBudget({ contextWindow: 16000, reserveTokens: 4000 });
  const view = modelSkillCatalog(entries, budget);
  expect(view.skillsCatalog?.length).toBeGreaterThan(0);
  expect(view.additionalSkillNames?.length).toBeGreaterThan(0);
  expect([
    ...(view.skillsCatalog ?? []).map((row) => row.name),
    ...(view.additionalSkillNames ?? []),
  ]).toEqual(entries.map((row) => row.name));
  expect(encodeContext(view)).not.toContain("private-location");
  expect(estimateTokens(encodeContext(view))).toBeLessThanOrEqual(1200);
  expect(modelSkillCatalog(entries, budget)).toStrictEqual(view);
  const output = { mode: "hybrid", text: { matches: ["one"] }, semantic: { matches: ["two"] } };
  const search = {
    ...observation("search"),
    name: "code_search.search",
    output: { ...output, skills: entries },
  };
  expect(withoutSkillHints(search).output).toEqual(output);
  expect(projectEvidenceOutput(search)).toEqual(output);
  expect(search.output.skills).toBe(entries);
  expect(withoutSkillHints({ ...search, ok: false }).output).toBe(search.output);
});

it("[skills.origin] does not treat repeated human text as skill activation or route on skill contents", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp(fixture.settings, new FakePlanningModel());
  const { store, engine } = app.services;
  try {
    const { id } = await engine.createSession("demo");
    const input = activatedSkillText(skill);
    await engine.steer(id, input, "WEB");
    await engine.steer(id, input, "WEB");
    expect(engine.pendingSkills(id).size).toBe(0);
    await engine.steerSkill(id, { ...skill, instructions: "GitHub MCP push" }, "VSCODE");
    expect(store.steeringIntent(id)).toEqual([input, input]);
    expect(engine.pendingSkills(id)).toEqual(new Set(["project/fixture-audit"]));
    expect(store.listSteering(id, true)).toHaveLength(3);
    await engine.steerSkill(id, { ...skill, instructions: "revised" }, "WEB");
    await engine.steerSkill(id, { ...skill, instructions: "revised" }, "VSCODE");
    expect(store.listSteering(id, true)).toHaveLength(4);
    expect(store.listSteering(id, true).some((row) => row.content.includes("revised"))).toBe(true);
    store.consumeSteering(store.listSteering(id, true).map((row) => row.id));
    expect(engine.pendingSkills(id).size).toBe(0);
  } finally {
    await app.close();
    await fixture.cleanup();
  }
});

it("[skills.wire] routes steering to all four Explorers exactly once", () => checkWire("thorough"));
it("[skills.repair] keeps one copy during verifier repair", () => checkWire("repair"));
it("[skills.repeat] preserves calls when a manually selected skill is activated twice", () =>
  checkWire("reactivate"));
it("[skills.fallback] keeps only one handoff during a missing-edit retry", () =>
  checkWire("missing-edit"));
it("[skills.first] delivers an activation before compaction", () => checkWire("compact"));
it("[skills.minimal] omits the directory without activation rights", () => checkWire("minimal"));

async function checkWire(mode: string) {
  const fixture = await fixtureWorkspace();
  const cwd = fixture.repoPath;
  const dir = path.join(cwd, ".agents", "skills", skill.name);
  await mkdir(dir, { recursive: true });
  const long = mode === "compact" ? `${"a ".repeat(2800)}end-marker` : "";
  await writeFile(
    path.join(dir, "SKILL.md"),
    `---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n\n${skill.instructions}${long}\n`,
  );
  await writeFile(path.join(cwd, "AGENTS.md"), "project-marker\n");
  await execa("git", ["add", ".agents", "AGENTS.md"], { cwd });
  await execa("git", ["commit", "-qm", "fixture"], { cwd });
  const app = createApp(
    {
      ...fixture.settings,
      modelProvider: "openai",
      executionProfile: mode === "thorough" ? "thorough" : "fast",
      maxRepairRounds: 1,
      compactionTriggerChars: 4000,
    },
    new FakePlanningModel(),
  );
  const { engine, store, multiAgent, skills } = app.services;
  const requests: {
    role: string;
    body: number;
    description: number;
    project: number;
    paths: boolean;
    ids: string[];
    end: boolean;
    offered: boolean;
  }[] = [];
  let coder = 0;
  let verifier = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const { messages, tools } = JSON.parse(String(init?.body)) as {
      messages: {
        content: string;
        role: string;
        tool_call_id: string;
        tool_calls?: { id: string }[];
      }[];
      tools?: { function: { name: string } }[];
    };
    const { role, artifacts } = decode(messages[1]?.content ?? "") as {
      role: string;
      artifacts: { skillsCatalog?: unknown };
    };
    const activate = tools?.find((item) => item.function.name.includes("skills"));
    const text = JSON.stringify(messages);
    const count = (marker: string) => text.split(marker).length - 1;
    const ids = messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id);
    expect(ids).toEqual(messages.flatMap((m) => m.tool_calls?.map((c) => c.id) ?? []));
    requests.push({
      role,
      body: count(skill.instructions),
      description: count(skill.description),
      project: count("project-marker"),
      paths: JSON.stringify(artifacts.skillsCatalog ?? []).includes("location"),
      ids,
      end: text.includes("end-marker"),
      offered: !!activate,
    });
    if (role === "coder") {
      coder++;
      if (
        activate &&
        ((mode === "reactivate" && coder <= 2) || (mode === "compact" && coder === 1))
      )
        return Response.json({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: `c${coder}`,
                    type: "function",
                    function: {
                      name: activate.function.name,
                      arguments: JSON.stringify({ name: skill.name }),
                    },
                  },
                ],
              },
            },
          ],
        });
      if (mode === "missing-edit" && coder === 1)
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ type: "final", content: "done" }) } }],
        });
    }
    if (role === "verifier") verifier++;
    const artifact =
      role === "explorer"
        ? { ok: true }
        : role === "coder"
          ? { patch: helloPatch() }
          : { approved: mode !== "repair" || verifier > 1, reason: "fixture" };
    return Response.json({
      choices: [
        { message: { content: JSON.stringify({ type: "final", content: "done", artifact }) } },
      ],
    });
  });
  try {
    const session = await engine.createSession("demo");
    const id = session.id;
    await engine.generatePlan(id, "Update greeting");
    await engine.resolveApproval(id, true, store.currentPlanSeq(id));
    const manual = mode !== "compact" && mode !== "minimal";
    if (mode === "minimal")
      store.changeContext(id, {
        action: "set",
        version: 0,
        profile: "balanced",
        inherit: true,
        minimal: true,
      });
    if (manual) {
      const activated = skills.activate(skill.name, session.worktreePath);
      await Promise.all([
        engine.steerSkill(id, activated, "WEB"),
        engine.steerSkill(id, activated, "VSCODE"),
      ]);
      expect(store.listSteering(id, true)).toHaveLength(1);
    }
    expect((await multiAgent.executeReadyTasks(id)).completedTaskIds).toHaveLength(1);
    expect(requests.filter((row) => row.role === "explorer")).toHaveLength(
      mode === "thorough" ? 4 : 0,
    );
    const coders = requests.filter((row) => row.role === "coder");
    expect(coders).toHaveLength(mode === "reactivate" ? 3 : mode === "minimal" ? 1 : 2);
    for (const row of requests) {
      expect(row.project).toBe(1);
      expect(row.paths).toBe(false);
      expect(row.body).toBe(Number(manual || (mode === "compact" && row.ids.length > 0)));
      // Missing-edit recovery offers tool definitions in text instead of native tools.
      expect(row.description).toBe(
        Number(row.offered || (mode === "missing-edit" && row === coders[1])),
      );
    }
    if (mode === "minimal") expect(requests.every((row) => !row.offered)).toBe(true);
    if (mode === "repair") expect(verifier).toBe(2);
    if (mode === "reactivate") {
      const meters = store
        .listEvents(id, 0, 1000)
        .filter((e) => e.eventType === "LEASE_RENEWED")
        .map((e) => e.payload.contextMeter);
      expect(meters).toContainEqual(
        expect.objectContaining({
          refinement: { skillReferences: 2, readReferences: 0, namesOnly: 0 },
        }),
      );
      expect(JSON.stringify(meters)).not.toContain(skill.instructions);
      expect(new Set(coders[2]?.ids).size).toBe(2);
      expect(coders[1]?.ids).toEqual(coders[2]?.ids.slice(0, 1));
    }
    if (mode === "compact")
      expect(coders[1]).toMatchObject({ ids: [expect.any(String)], body: 1, end: true });
    const events = store
      .listEvents(id, 0, 1000)
      .filter((e) => e.eventType === "SUBAGENT_DISPATCHED");
    expect(JSON.stringify(events)).not.toContain(skill.instructions);
  } finally {
    vi.restoreAllMocks();
    await app.close();
    await fixture.cleanup();
  }
}
