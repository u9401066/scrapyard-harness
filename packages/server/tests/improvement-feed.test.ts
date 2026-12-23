// SPDX-License-Identifier: Apache-2.0
import { link, mkdir, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { presentImprovement } from "@scrapyard/client/presentation";
import { improvementWorkSchema, taskCenterSchema } from "@scrapyard/protocol";
import { expect, it, vi } from "vitest";
import { improvementFixture } from "../../client/tests/improvement-fixture.js";
import { createApp } from "../src/http/app.js";
import { workspaceUpdates } from "../src/http/workspace-updates.js";
import { ImprovementFeed, readProgress } from "../src/persistence/improvement-feed.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

it("[improvement.feed] forwards only safe per-role receipts and updates a subscribed inbox without chat events", async () => {
  const fixture = await fixtureWorkspace();
  const root = join(fixture.root, "progress"),
    now = Date.now(),
    dir = join(root, "runs");
  await mkdir(dir, { recursive: true });
  const status = {
    checked: now,
    state: "running",
    pending: { kind: "control", id: "private-material" },
    total: 30,
    controlRuns: 2,
    proposalCount: 5,
    mission: "private-material",
    directions: [
      { area: "search", verified: 1, proposals: 3, readyForTests: 2, label: "private-material" },
    ],
  };
  await writeFile(join(root, "status.json"), JSON.stringify(status));
  const row = {
    started: now,
    kind: "draft",
    area: "search",
    stage: "inspect",
    status: "running",
    requests: 2,
    cache: 48,
    tokens: 99,
    ms: 120,
    roles: ["coder", "private-material"],
    turns: [
      {
        role: "coder",
        phase: "tool",
        tokens: 99,
        ms: 120,
        tools: ["coder.apply_patch"],
        content: "private-material",
      },
    ],
    tools: ["coder.apply_patch", "private-material"],
    toolErrors: 0,
    truncated: 0,
    notes: "private-material",
    grade: { syntax: true, pinnedBoundary: true, onlyNamedBody: true, behaviorTested: false },
  };
  for (let i = 0; i < 22; i++)
    await writeFile(join(dir, now - i + ".json"), JSON.stringify({ ...row, started: now - i }));
  const app = createApp({ ...fixture.settings, improvementDir: root }, new FakePlanningModel());
  const live = app.services.improvement;
  const stream = workspaceUpdates(app.services.store, undefined, live);
  try {
    const res = await app.inject({ url: "/v1/workspace/tasks" });
    expect(res.statusCode).toBe(200);
    const view = taskCenterSchema.parse(res.json()).improvement;
    expect(view?.runs).toHaveLength(20);
    expect(view?.next).toBe("control");
    expect(view?.runs[0]?.turns?.[0]).toMatchObject({
      phase: "tool",
      tokens: 99,
      tools: ["coder.apply_patch"],
    });
    expect(view?.runs[0]).toMatchObject({
      tools: ["coder.apply_patch", "other"],
      roles: ["coder", "other"],
      behavior: false,
      started: now,
    });
    expect(res.body).not.toContain("private-material");
    expect(readProgress(root, now + 26 * 60_000).state).toBe("stale");
    const initial = stream.read().toString();
    expect(initial).toContain('"improvementAvailable":true');
    expect(initial).not.toContain("private-material");
    const unconfigured = workspaceUpdates(app.services.store);
    try {
      expect(unconfigured.read().toString()).not.toContain("improvementAvailable");
    } finally {
      unconfigured.destroy();
    }
    await writeFile(
      join(dir, now + ".json"),
      JSON.stringify({ ...row, requests: 3, status: "draft", ended: now + 50 }),
    );
    await vi.waitFor(() => expect(stream.readableLength).toBeGreaterThan(0), { timeout: 8000 });
    const update = stream.read().toString();
    expect(update).toContain('"tasks":true');
    expect(update).toContain('"improvementAvailable":true');
    expect(update).toContain('"messages":false');
    expect(live?.snapshot().runs[0]?.requests).toBe(3);
    expect(app.services.store.listConversations()).toHaveLength(0);
    await unlink(join(dir, now + ".json"));
    await symlink(join(root, "status.json"), join(dir, now + ".json"));
    expect(new ImprovementFeed(root).snapshot().state).toBe("unavailable");
  } finally {
    stream.destroy();
    await app.close();
    await fixture.cleanup();
  }
}, 16000);

it("[improvement.isolation] keeps nineteen verified receipts on one broken file, rejects identity violations, and recovers after repair", async () => {
  const f = await fixtureWorkspace();
  const root = join(f.root, "progress");
  const dir = join(root, "runs");
  const now = Date.now();
  const { status, receipts } = improvementFixture(now);
  const feed = new ImprovementFeed(root);
  const file = (i: number) => join(dir, now - i + ".json");
  const receipt = (i: number) => ({ ...receipts[0], started: now - i, ended: now });
  const denied = () =>
    expect(feed.snapshot()).toEqual({
      state: "unavailable",
      checked: 0,
      total: 0,
      proposals: 0,
      controls: 0,
      directions: [],
      runs: [],
    });
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(join(root, "status.json"), JSON.stringify({ ...status, total: 21 }));
    for (let i = 0; i <= 20; i++) await writeFile(file(i), JSON.stringify(receipt(i)));
    for (const broken of [
      "{",
      "x".repeat(131073),
      JSON.stringify({ ...receipt(4), tokens: -1 }),
      JSON.stringify({ ...receipt(4), grade: { behaviorTested: false, behaviorResult: "passed" } }),
    ]) {
      await writeFile(file(4), broken);
      const progress = feed.snapshot();
      expect(progress.missing).toBe(1);
      expect(progress.runs).toHaveLength(19);
      expect(progress.runs.at(-1)?.started).toBe(now - 19);
      expect(presentImprovement(progress).missing).toContain("20 筆中有 1 筆損壞");
    }
    await writeFile(file(4), JSON.stringify(receipt(3)));
    denied();
    await unlink(file(4));
    await symlink(file(3), file(4));
    denied();
    await unlink(file(4));
    await link(file(3), file(4));
    denied();
    await unlink(file(4));
    await writeFile(file(4), JSON.stringify(receipt(4)));
    expect(feed.snapshot().runs).toHaveLength(20);
    expect(feed.snapshot().missing).toBeUndefined();
    const alias = join(f.root, "alias");
    await symlink(root, alias);
    expect(new ImprovementFeed(alias).snapshot().runs).toEqual([]);
    await writeFile(join(root, "status.json"), "{");
    denied();
  } finally {
    await f.cleanup();
  }
});
it("[improvement.receipts] projects model lanes, limits and test, review and integration evidence independently", async () => {
  const f = await fixtureWorkspace();
  const root = join(f.root, "progress");
  const dir = join(root, "runs");
  const now = Date.now();
  const { progress, status, receipts } = improvementFixture(now);
  try {
    await mkdir(dir, { recursive: true });
    const write = async (data: unknown) =>
      writeFile(join(root, "status.json"), JSON.stringify(data));
    await write(status);
    for (const row of receipts)
      await writeFile(join(dir, row.started + ".json"), JSON.stringify(row));
    const result = readProgress(root, now);
    expect(result).toEqual(progress);
    expect(JSON.stringify(result)).not.toContain("private-material");
    const view = presentImprovement(result);
    expect(view.pending.map((r) => r.id)).toEqual([progress.runs[2]!.started]);
    expect(view.details[0]!.lines.at(-1)).toContain("行為測試未執行");
    expect(view.details[1]!.lines.at(-1)).toContain("行為測試失敗");
    expect(view.details[2]!.lines.at(-1)).toContain("行為測試通過 · 待人工審查 · 未整合");
    expect(view.details[3]!.lines.at(-1)).toContain("審查拒絕 · 未整合 · 原因 · 修改範圍");
    expect(view.details[4]!.lines.at(-1)).toContain("審查通過 · 已整合");
    expect(view.details[5]!.model).toBe("模型未標示");
    expect(view.details[5]!.lines.at(-1)).not.toContain("行為測試通過");
    const timedOut = presentImprovement({
      ...result,
      runs: result.runs.map((r) => ({ ...r, status: "timeout" as const })),
    });
    expect(timedOut.workers[0]?.lines.join(" ")).toMatch(/模型目錄可用.*上一輪推論逾時/);
    const lanes = view.workers;
    expect(lanes[0]!.title).toContain("已達單日上限 · 剩餘 0 次");
    expect(lanes[0]!.lines.join(" ")).toMatch(/模型目錄可用.*最早再評估.*不保證開工.*最近成功/);
    expect(lanes[1]!.lines.join(" ")).toContain("需人工恢復派工。再評估時間未定");
    expect(lanes[2]!.title).toBe("DS1214 · 待派工 · 剩餘 35 次");
    expect(view.details[1]!.model).toBe("DS1214");
    expect(view.label).toBe("Glimmer / Inkling / DS1214");
    await write({
      ...status,
      lanes: [{ ...status.lanes[0], state: "review-backlog", discoveries24h: 41 }],
    });
    const adaptive = readProgress(root, now);
    expect(adaptive.lanes?.[0]?.remaining).toBeUndefined();
    const lane = presentImprovement(adaptive).workers[0]!;
    expect(lane.title).toBe("Glimmer · 優先驗證 · 近 24 小時探索 41 次");
    expect(lane.lines.join(" ")).toContain("仍可處理現有工作");
    await write({ ...status, lanes: status.lanes.slice(0, 2) });
    const pair = presentImprovement(readProgress(root, now));
    expect(pair.label).toBe("Glimmer / Inkling");
    expect(pair.details[1]!.model).toBe("DS1214");
    await write({ ...status, lanes: status.lanes.slice(2) });
    expect(presentImprovement(readProgress(root, now)).label).toBe("DS1214");
    await write({ ...status, lanes: [...status.lanes, status.lanes[2]] });
    expect(new ImprovementFeed(root).snapshot().state).toBe("unavailable");
    await write({ ...status, lanes: [status.lanes[0], status.lanes[0]] });
    expect(new ImprovementFeed(root).snapshot().state).toBe("unavailable");
    await write({ ...status, lanes: [{ ...status.lanes[0], lane: "private-material" }] });
    expect(new ImprovementFeed(root).snapshot().state).toBe("unavailable");
  } finally {
    await f.cleanup();
  }
});

// These private fields model the worker's files, never the device contract.
async function threadFixture() {
  const f = await fixtureWorkspace();
  const root = join(f.root, "progress");
  const dir = join(root, "runs");
  await mkdir(dir, { recursive: true });
  const now = Date.now();
  const { status, receipts } = improvementFixture(now);
  const id = "draft-" + "a".repeat(24);
  const shared = {
    ...receipts[0],
    area: "client",
    slot: 1,
    revision: "b".repeat(40),
    base: "c".repeat(64),
    ended: now,
  };
  const idea = {
    ...shared,
    started: now - 100,
    ended: now - 94,
    kind: "discovery",
    status: "proposed",
    ideaId: id,
    ideaHash: "d".repeat(64),
    symbol: "codeCaption",
    mode: "fix",
  };
  const topic = {
    id,
    area: idea.area,
    slot: idea.slot,
    base: idea.base,
    started: idea.started,
    ideaHash: idea.ideaHash,
    mode: idea.mode,
    topic: "caption-crlf",
  };
  const trial = {
    ...shared,
    started: now - 90,
    kind: "draft",
    id,
    patch: "e".repeat(64),
    inspection: { hash: "f".repeat(64) },
    contentHash: "f".repeat(64),
    independent: { implementationChanged: true },
    hunks: ["-4,3 +4,2", "-20 +19,3"],
    lines: [3, 2],
  };
  const save = <T extends { started: number }>(data: T) =>
    writeFile(join(dir, data.started + ".json"), JSON.stringify(data));
  const index = (topics: unknown, replays?: unknown) =>
    writeFile(join(root, "status.json"), JSON.stringify({ ...status, topics, replays }));
  await index([topic]);
  await save(idea);
  await save(trial);
  return {
    cleanup: f.cleanup,
    now,
    topic,
    idea,
    trial,
    save,
    index,
    read: () => readProgress(root, now),
  };
}

it("[improvement.threads] binds only a prior proposal with matching revision, base and scope, and counts distinct visible patches", async () => {
  const { cleanup, trial, idea, now, save, read } = await threadFixture();
  try {
    const [first, proposal] = read().runs;
    const thread = proposal?.work?.thread;
    expect(thread).toMatch(/^[a-f0-9]{20}$/);
    expect(proposal?.work).toEqual({
      thread,
      mode: "fix",
      target: "codeCaption",
      topic: "caption-crlf",
    });
    expect(first?.work).toEqual({
      ...proposal?.work,
      variant: 1,
      hunks: 2,
      added: 3,
      removed: 2,
      checked: true,
      changed: true,
    });
    await save({ ...trial, started: now - 80, lane: "ds1214", patch: "0".repeat(64) });
    await save({ ...trial, started: now - 70, lane: "inkling" });
    expect(read().runs.map((r) => [r.work?.thread, r.work?.variant])).toEqual([
      [thread, 1],
      [thread, 2],
      [thread, 1],
      [thread, undefined],
    ]);
    for (const delta of [
      { id: "draft-" + "0".repeat(24) },
      { id: undefined },
      { revision: "1".repeat(40) },
      { base: "2".repeat(64) },
      { slot: 3 },
      { area: "planning" },
      { kind: "control" },
      { kind: "candidate" },
    ]) {
      await save({ ...trial, ...delta, started: now - 50 });
      const run = read().runs[0]!;
      expect(run.work?.added).toBe(3);
      expect(run.work?.thread).toBeUndefined();
      expect(run.work?.target).toBeUndefined();
      expect(run.work?.variant).toBeUndefined();
    }
    await save({ ...trial, started: now - 110 });
    expect(read().runs.at(-1)?.work?.thread).toBeUndefined();
    await save({ ...trial, started: now - 99 });
    expect(read().runs.find((r) => r.started === now - 99)?.work?.thread).toBeUndefined();
    await save({ ...idea, started: now - 95 });
    expect(read().runs.every((r) => !r.work?.thread)).toBe(true);
    await save({ ...idea, status: "invalid", rejection: "length", started: now - 95 });
    const runs = read().runs;
    expect(runs.find((r) => r.started === now - 95)?.work).toEqual({
      mode: "fix",
      target: "codeCaption",
      rejection: "length",
    });
    expect(runs.find((r) => r.started === trial.started)?.work?.thread).toBe(thread);
  } finally {
    await cleanup();
  }
});

it("directs a reviewer to the remaining candidate after a different model returned an incomplete trial", async () => {
  const { cleanup, trial, now, save, read } = await threadFixture();
  try {
    await save({
      ...trial,
      started: now - 80,
      lane: "ds1214",
      status: "incomplete",
      truncated: 4,
      toolErrors: 1,
      patch: "0".repeat(64),
    });
    const view = presentImprovement(read());
    expect(view.threads).toHaveLength(1);
    const subject = view.threads[0]!;
    expect(subject).toMatchObject({
      status: "待驗證",
      attention: true,
      signal: "最近一輪未完成",
      versions: 2,
      next: "用重現案例驗證第 1 稿（Glimmer）",
    });
    expect(subject.runs[0]?.reason).toContain("4 次輸出截斷、1 次工具錯誤");
  } finally {
    await cleanup();
  }
});

it("[improvement.privacy] strips private content, validates every topic identity and keeps old or damaged metadata independent", async () => {
  const { cleanup, trial, topic, idea, save, index, read } = await threadFixture();
  try {
    const privateText = "private-material";
    await save({
      ...idea,
      topic: "caption-cr",
      work: { topic: "caption-cr" },
      content: privateText,
    });
    for (const topics of [
      undefined,
      privateText,
      [],
      [topic, topic],
      Array(21).fill(topic),
      ...[
        { id: trial.id + "x" },
        { area: "planning" },
        { slot: 4 },
        { started: topic.started + 1 },
        { mode: "feature" },
        { base: "1".repeat(64) },
        { ideaHash: "2".repeat(64) },
        { topic: "identifier-failure" },
        { topic: privateText },
        { change: privateText },
      ].map((extra) => [{ ...topic, ...extra }]),
    ]) {
      await index(topics);
      const progress = read();
      expect(progress.runs).toHaveLength(2);
      for (const run of progress.runs) {
        expect(run.work?.target).toBe("codeCaption");
        expect(run.work?.topic).toBeUndefined();
      }
    }
    await index([null, topic]);
    await save({
      ...trial,
      patch: privateText,
      contentHash: "3".repeat(64),
      lines: [3, -2],
      hunks: [privateText],
      work: { thread: privateText },
    });
    const result = read();
    expect(result.runs[0]?.work).toEqual({ ...result.runs[1]?.work, checked: false });
    expect(result.runs[0]?.work?.topic).toBe("caption-crlf");
    const payload = JSON.stringify(result);
    for (const token of [
      privateText,
      idea.revision,
      idea.base,
      idea.ideaId,
      idea.ideaHash,
      trial.patch,
      trial.contentHash,
    ])
      expect(payload).not.toContain(token);
    for (const symbol of [privateText, "planInputWindow", undefined]) {
      await save({ ...idea, symbol });
      const [attempt, discovery] = read().runs;
      expect(discovery?.work).toEqual({ mode: "fix" });
      expect(attempt?.work).toEqual({ checked: false });
    }
    for (const forged of [
      { target: privateText },
      { thread: privateText },
      { topic: privateText },
      { rejection: privateText },
      { content: privateText },
      { variant: 0 },
      { hunks: -1 },
    ])
      expect(improvementWorkSchema.safeParse(forged).success).toBe(false);
  } finally {
    await cleanup();
  }
});

it("[improvement.replay] keeps later maintainer decisions separate, bound to the exact inspected draft and its original result", async () => {
  const { cleanup, trial, save, index, topic, read } = await threadFixture();
  try {
    const artifact = "8".repeat(40);
    const result = { decision: "integrated", total: 80, baseline: 70, passed: 80, regressions: 0 };
    const receipt = {
      ...trial,
      review: "pending",
      integration: "not-integrated",
      artifact,
      commit: artifact,
      replay: result,
      work: { replay: result },
    };
    const { started, id, area, slot, revision, base, contentHash, patch } = receipt;
    const record = {
      started,
      id,
      area,
      slot,
      revision,
      base,
      contentHash,
      patch,
      artifact,
      lane: "glimmer",
      result,
    };
    await save(receipt);
    expect(read().runs[0]?.work?.replay).toBeUndefined();
    await index([topic], [record]);
    const snapshot = read();
    expect(snapshot.runs[0]).toMatchObject({
      behaviorResult: "not-run",
      review: "pending",
      integration: "not-integrated",
      work: { replay: result },
    });
    for (const value of [artifact, contentHash, patch, revision, base, id, "private-material"])
      expect(JSON.stringify(snapshot)).not.toContain(value);
    const view = presentImprovement(snapshot);
    expect(view.pending).toHaveLength(0);
    expect(view.threads[0]).toMatchObject({ stage: 4, status: "已採用" });
    expect(view.details[0]?.lines.join(" ")).toContain("原版 70/80 → 本稿 80/80");
    // The earlier discovery must still show its own original, untested result.
    expect(JSON.stringify(view.details[0])).not.toMatch(/候選待測|仍缺少重現|行為測試未執行/);
    expect(view.details[1]?.lines.join(" ")).toContain("行為測試未執行");
    for (const [decision, baseline, label] of [
      ["unchanged", 80, "保留原版"],
      ["alternative", 70, "另稿獲選"],
    ] as const) {
      await index([topic], [{ ...record, result: { ...result, decision, baseline } }]);
      const updated = presentImprovement(read());
      expect(updated.threads[0]).toMatchObject({ stage: 3, status: label });
      expect(updated.details[0]?.status).toBe(label);
    }
    for (const invalid of [
      [record, record],
      [{ ...record, patch: "1".repeat(64) }],
      [{ ...record, lane: "inkling" }],
      [{ ...record, result: { ...result, regressions: 1 } }],
      [{ ...record, result: { ...result, baseline: 80 } }],
      [{ ...record, result: { ...result, passed: 79 } }],
      [{ ...record, result: { ...result, extra: "untrusted" } }],
      [{ ...record, revision: "2".repeat(40) }],
      [{ ...record, slot: 2 }],
      [{ ...record, started: started + 1 }],
    ]) {
      await index([topic], invalid);
      expect(read().runs[0]?.work?.replay).toBeUndefined();
      expect(presentImprovement(read()).pending).toHaveLength(1);
    }
    await index([topic], [record]);
    for (const delta of [
      { commit: "3".repeat(40) },
      { inspection: { hash: "9".repeat(64) } },
      { truncated: 1 },
      { review: "rejected" },
      { status: "incomplete" },
      { grade: { ...trial.grade, syntax: false } },
      { independent: { implementationChanged: false } },
    ]) {
      await save({ ...receipt, ...delta });
      expect(read().runs[0]?.work?.replay).toBeUndefined();
    }
  } finally {
    await cleanup();
  }
});
