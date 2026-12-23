// SPDX-License-Identifier: Apache-2.0
import { link, mkdir, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { presentImprovement } from "@scrapyard/client/presentation";
import { taskCenterSchema } from "@scrapyard/protocol";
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
