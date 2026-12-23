// SPDX-License-Identifier: Apache-2.0
import { mkdir, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { taskCenterSchema } from "@scrapyard/protocol";
import { expect, it, vi } from "vitest";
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
