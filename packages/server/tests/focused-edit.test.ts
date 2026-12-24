// SPDX-License-Identifier: Apache-2.0
import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import { readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { KernelTurn } from "@scrapyard/kernel";
import { decode } from "@toon-format/toon";
import { expect, it, vi } from "vitest";
import {
  approvedObjective,
  editPhase,
  focusedPath,
  smallSource,
} from "../src/agents/focused-edit.js";
import { nodeImage } from "../src/environment.js";
import { createApp } from "../src/http/app.js";
import { ToolPolicy } from "../src/policy.js";
import { taskEnvironment } from "../src/store/task-environment.js";
import { createPlan, FakePlanningModel, fixtureWorkspace, helloPatch } from "./helpers.js";

const target = "hello.txt";
const title = "Update hello.txt";
const goal = "Update hello.txt by adding only the word scrapyard on a new line.";
it("[focus.scope] requires one explicit small source, both permissions, no partial, secret or conflicting intent", async () => {
  const policy = new ToolPolicy();
  const plan = createPlan(goal);
  expect(approvedObjective(plan, title)).toBe(goal);
  expect(
    approvedObjective({ ...plan, tasks: [...plan.tasks, ...plan.tasks] }, title),
  ).toBeUndefined();
  for (const objective of [title, "token=fixture", "x".repeat(2049)])
    expect(approvedObjective({ ...plan, objective }, title)).toBeUndefined();
  expect(focusedPath(goal, title, "", policy)).toBe(target);
  expect(focusedPath("只修改 src/lib.ts 內的字串。", "更新 src/lib.ts", "", policy)).toBe(
    "src/lib.ts",
  );
  for (const text of [
    "Never read hello.txt",
    "Only read hello.txt. Do not change hello.txt",
    "Check records and update hello.txt",
    "Update hello.txt after checking the records",
    "更新 hello.txt 前先查詢紀錄",
    "Discuss whether to update hello.txt",
    "Edit src/hello.txt",
    "Replace hello.txt and main.ts",
    "See ../hello.txt",
    "Remove hello.txt",
  ])
    expect(focusedPath(text, title, "", policy)).toBeUndefined();
  for (const tool of ["apply_patch", "filesystem.read_file"])
    expect(
      focusedPath(goal, title, "", new ToolPolicy([{ tool, action: "ask", pattern: target }])),
    ).toBeUndefined();
  const tools = ["filesystem.read_file", "apply_patch", "terminal.exec"].map((name, i) => ({
    name,
    group: i === 0 ? "filesystem" : "shell",
    readOnly: i === 0,
    description: "fixture",
  }));
  const turn: KernelTurn = {
    sessionId: "s",
    agentRunId: "a",
    objective: title,
    systemPrompt: "",
    artifacts: {},
    observations: [],
  };
  expect(editPhase(target, turn, tools)?.stage).toBe("read");
  expect(editPhase(target, turn, tools.slice(1))).toBeUndefined();
  expect(editPhase(target, { ...turn, steering: ["new instructions"] }, tools)).toBeUndefined();
  expect(
    editPhase(target, { ...turn, artifacts: { forceAnswerNow: true } }, tools),
  ).toBeUndefined();
  const read = {
    callId: "read",
    name: "filesystem.read_file",
    ok: true,
    arguments: { path: target },
    output: "hello",
  };
  expect(editPhase(target, { ...turn, observations: [read] }, tools)?.tools).toEqual(
    tools.slice(0, 2),
  );
  for (const observations of [
    [read, read],
    [{ ...read, ok: false }],
    [{ ...read, output: "x".repeat(4097) }],
    [{ ...read, output: { truncated: true } }],
  ])
    expect(editPhase(target, { ...turn, observations }, tools)).toBeUndefined();
  const fx = await fixtureWorkspace();
  try {
    await symlink(join(fx.repoPath, target), join(fx.repoPath, "other.txt"));
    expect(await smallSource(fx.repoPath, "other.txt")).toBe(false);
    expect(await smallSource(fx.repoPath, target)).toBe(true);
    await writeFile(join(fx.repoPath, target), "x".repeat(4097));
    expect(await smallSource(fx.repoPath, target)).toBe(false);
  } finally {
    await fx.cleanup();
  }
});

it("[focus.handoff] sends the approved constraint and one real scoped read to the fast coder, with independent review before commit", async () => {
  const fx = await fixtureWorkspace();
  const app = createApp({ ...fx.settings, maxRepairRounds: 0 }, new FakePlanningModel());
  const { engine, multiAgent, store } = app.services;
  const turns: { role: string; tools: string[]; read: number; goal: unknown }[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const req = JSON.parse(String(init?.body));
    const data = decode(req.messages[1].content) as {
      role: string;
      artifacts: Record<string, unknown>;
    };
    turns.push({
      role: data.role,
      tools: (req.tools ?? []).map((t: { function: { name: string } }) => t.function.name),
      read: req.messages.filter((m: { role: string }) => m.role === "tool").length,
      goal: data.artifacts.approvedObjective,
    });
    const artifact =
      data.role === "coder" ? { patch: helloPatch() } : { approved: true, reason: "checked" };
    return Response.json({
      choices: [
        { message: { content: JSON.stringify({ type: "final", content: "done", artifact }) } },
      ],
      usage: { prompt_tokens: 11, completion_tokens: 7 },
    });
  });
  try {
    const s = await engine.createSession("demo");
    await engine.submitPlan(s.id, createPlan(goal));
    await engine.resolveApproval(s.id, true, store.currentPlanSeq(s.id));
    const result = await multiAgent.executeReadyTasks(s.id, { profile: "fast" });
    expect(result.completedTaskIds).toHaveLength(1);
    expect(turns[0]).toEqual({
      role: "coder",
      tools: expect.arrayContaining(["filesystem__read_file", "apply_patch"]),
      read: 1,
      goal,
    });
    expect(turns[0]?.tools).toHaveLength(2);
    expect(turns[1]).toMatchObject({ role: "verifier", goal });
    const reads = store
      .listEvents(s.id)
      .filter(
        (e) => e.eventType === "PLUGIN_TOOL_SUCCEEDED" && e.payload.tool === "filesystem.read_file",
      );
    expect(reads).toHaveLength(1);
    expect(await readFile(join(fx.repoPath, target), "utf8")).toBe("hello\n");
    expect(await readFile(join(s.worktreePath, target), "utf8")).toBe("hello\nscrapyard\n");
  } finally {
    spy.mockRestore();
    await app.close();
    await fx.cleanup();
  }
});

it("[focus.environment] only a passing receipt for the latest version, exact submission, image and revision proves the project baseline", async () => {
  const fx = await fixtureWorkspace();
  const app = createApp(fx.settings, new FakePlanningModel());
  try {
    const { engine, store } = app.services;
    const session = await engine.createSession("demo");
    const db = store.database;
    const item = randomUUID(),
      project = randomUUID(),
      req = randomUUID(),
      sha = "e".repeat(40);
    const state = (head = sha) => taskEnvironment(db, session, async () => head);
    expect(await state()).toBeUndefined();
    db.prepare("INSERT INTO work_projects VALUES(?,?,?)").run(project, "demo", "[]");
    db.prepare("INSERT INTO work_items VALUES(?,?,?,?,?)").run(item, project, "work", "ok", 1);
    db.prepare("INSERT INTO work_members VALUES(?,?,?,?,?)").run(
      item,
      session.repoId,
      "head",
      sha,
      req,
    );
    db.prepare("INSERT INTO workspace_submissions VALUES(?,?,?)").run(req, "test", session.id);
    const profile = (v: number) =>
      db
        .prepare("INSERT INTO work_environments VALUES(?,?,?,?,?,?)")
        .run(item, session.repoId, v, "test", nodeImage, 30);
    const receipt = (v: number, stage: string, image = nodeImage) =>
      db.prepare("INSERT INTO work_checks(item_id,repo_id,version,receipt) VALUES(?,?,?,?)").run(
        item,
        session.repoId,
        v,
        JSON.stringify({
          sha,
          stage,
          image,
          lockHash: null,
          dependencies: 0,
          downloads: false,
          at: 1,
          ms: 1,
        }),
      );
    profile(1);
    expect(await state()).toBe("unchecked");
    receipt(1, "passed");
    expect(await state()).toBe("baseline-passed");
    expect(await state("a".repeat(40))).toBe("stale");
    receipt(1, "timeout");
    expect(await state()).toBe("baseline-failed");
    profile(2);
    expect(await state()).toBe("unchecked");
    receipt(2, "passed", "older");
    expect(await state()).toBe("stale");
  } finally {
    await app.close();
    await fx.cleanup();
  }
});
