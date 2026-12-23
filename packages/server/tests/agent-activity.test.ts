// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { presentAgentActivity } from "@scrapyard/client/presentation";
import {
  activityLimits,
  affectsTaskRoute,
  agentActivitySchema,
  taskRouteSchema,
} from "@scrapyard/protocol";
import { expect, it } from "vitest";
import { createApp } from "../src/http/app.js";
import { createPlan, FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

async function setup() {
  const fixture = await fixtureWorkspace();
  const make = () => createApp(fixture.settings, new FakePlanningModel(), new FakeAgentModel());
  let app = make();
  const { store, engine } = app.services;
  const { id } = await engine.createSession("demo");
  await engine.submitPlan(id, createPlan());
  const taskId = store.listTasks(id)[0]!.id;
  const root = store.getOrchestratorRunId(id);
  function child(role: "explorer" | "coder" | "verifier", parentRunId = root) {
    return store.createAgentRun({
      sessionId: id,
      role,
      modelId: "synthetic",
      parentRunId,
      worktreePath: null,
    });
  }
  async function read() {
    const response = await app.inject({ url: "/v1/sessions/" + id + "/task-route" });
    expect(response.statusCode).toBe(200);
    return taskRouteSchema.parse(response.json());
  }
  return {
    store,
    engine,
    id,
    taskId,
    root,
    child,
    read,
    async reopen() {
      await app.close();
      app = make();
    },
    async cleanup() {
      await app.close();
      await fixture.cleanup();
    },
  };
}

it("[activity.thread] follows dispatch, real summary handoff, guidance and independent parallel tools in their original chat positions across restart", async () => {
  const { store, engine, id, taskId, root, child, read, reopen, cleanup } = await setup();
  try {
    expect((await read()).agentActivity).toBeUndefined();
    const user = store.appendEvent(id, root, "SESSION_CHAT", { role: "user", content: "first" });
    store.appendEvent(id, root, "SESSION_CHAT", {
      role: "assistant",
      content: "private-note",
      presentation: "activity",
    });
    const a = child("explorer"),
      b = child("coder"),
      c = child("coder");
    store.appendEvent(id, a, "SUBAGENT_DISPATCHED", {
      role: "explorer",
      taskId,
      focus: "tests and deterministic verification, lane=3",
    });
    store.finishAgentRun(a, { status: "completed", wallTimeMs: 111 });
    store.appendEvent(id, a, "SUBAGENT_RESULT", {
      role: "explorer",
      taskId,
      ok: true,
      summary: "private-summary",
    });
    store.appendEvent(id, b, "SUBAGENT_DISPATCHED", {
      role: "coder",
      taskId,
      attempt: 1,
      explorerRunIds: [a, a, randomUUID()],
    });
    store.appendEvent(id, c, "SUBAGENT_DISPATCHED", { role: "coder", taskId, attempt: 2 });
    store.appendEvent(id, b, "WORKFLOW_RECEIPT", { ids: [randomUUID()], note: "private-guidance" });
    store.appendEvent(id, b, "PLUGIN_TOOL_REQUESTED", {
      calls: [
        { tool: "apply_patch", revoked: false },
        { tool: "private-tool", revoked: true },
      ],
    });
    store.appendEvent(id, b, "PLUGIN_TOOL_STARTED", { tool: "apply_patch", args: "private-input" });
    store.appendEvent(id, c, "KERNEL_FAILURE", {
      tool: "apply_patch",
      kind: "repeat-blocked",
      error: "private-trace",
    });
    store.appendEvent(id, b, "PLUGIN_TOOL_SUCCEEDED", {
      tool: "apply_patch",
      output: "private-result",
    });
    store.appendEvent(id, c, "MODEL_RESPONSE_REJECTED", { kind: "output-limit" });
    store.finishAgentRun(c, { status: "failed", wallTimeMs: 98 });
    store.appendEvent(id, c, "SUBAGENT_RESULT", {
      role: "coder",
      taskId,
      ok: false,
      reason: "private-reason",
    });
    const interim = await read();
    expect(interim.agentActivity?.runs.map((r) => r.anchor)).toEqual([
      user.seq,
      user.seq,
      user.seq,
    ]);
    expect(interim.agentActivity?.runs[1]?.events.map((e) => e.kind)).toEqual([
      "dispatched",
      "guidance",
      "requested",
      "started",
      "succeeded",
    ]);
    expect(interim.agentActivity?.runs[2]?.events.map((e) => e.kind)).toEqual([
      "dispatched",
      "blocked",
      "truncated",
      "rejected",
    ]);
    const [first] = presentAgentActivity(interim);
    expect(first?.runs[0]?.task).toContain("測試與重現條件");
    expect(first?.runs[1]?.status).toBe("執行中");
    expect(first?.runs[1]?.messages).toEqual([
      "實作者 1 的任務附有 探索者 1 的摘要",
      "實作者 1 收到 1 則預排指引",
    ]);
    expect(first?.runs[2]?.tone).toBe("error");
    expect(JSON.stringify([first, interim.agentActivity])).not.toContain("private-");
    const assistant = store.appendEvent(id, root, "SESSION_CHAT", {
      role: "assistant",
      content: "response",
    });
    const d = child("verifier", b);
    store.appendEvent(id, d, "SUBAGENT_DISPATCHED", { role: "verifier", taskId });
    store.finishAgentRun(d, { status: "completed", wallTimeMs: 41 });
    store.appendEvent(id, d, "SUBAGENT_RESULT", {
      role: "verifier",
      taskId,
      ok: true,
      reason: "private-assessment",
    });
    store.finishAgentRun(b, {
      status: "completed",
      promptTokens: 321,
      completionTokens: 56,
      wallTimeMs: 1000,
    });
    store.appendEvent(id, b, "SUBAGENT_RESULT", { role: "coder", taskId, ok: true });
    const after = await read();
    const groups = presentAgentActivity(after);
    expect(groups.map((g) => g.anchor)).toEqual([user.seq, assistant.seq]);
    expect(groups[0]?.runs[1]?.summary).toContain("工具成功回傳 1 次");
    expect(groups[0]?.runs[1]?.summary).not.toContain("已回報結果");
    expect(groups[0]?.runs[1]?.usage).toContain("377 tokens");
    expect(groups[0]?.runs[1]?.verdict).toContain("沒有獨立驗收結論");
    expect(groups[1]?.runs[0]?.parentId).toBe(b);
    expect(groups[1]?.runs[0]?.verdict).toContain("審查通過");
    expect(JSON.stringify(groups)).not.toContain("private-");
    expect(engine.taskRoute(id).agentActivity).toEqual(after.agentActivity);
    await reopen();
    expect((await read()).agentActivity).toEqual(after.agentActivity);
  } finally {
    await cleanup();
  }
});

it("[activity.scope] keeps only confirmed actors, public tool vocabulary and the bounded timeline, even with a foreign event, retries or no chat", async () => {
  const { store, engine, id, taskId, child, read, cleanup } = await setup();
  try {
    const other = await engine.createSession("demo");
    const foreign = store.createAgentRun({
      sessionId: other.id,
      role: "explorer",
      modelId: "foreign",
      parentRunId: store.getOrchestratorRunId(other.id),
      worktreePath: null,
    });
    store.appendEvent(id, foreign, "SUBAGENT_DISPATCHED", { role: "explorer", taskId });
    const a = child("coder");
    store.appendEvent(id, a, "SUBAGENT_DISPATCHED", {
      role: "coder",
      taskId,
      explorerRunIds: [foreign],
    });
    store.appendEvent(other.id, a, "PLUGIN_TOOL_SUCCEEDED", { tool: "apply_patch" });
    expect(engine.taskRoute(other.id).agentActivity).toBeUndefined();
    const first = (await read()).agentActivity!;
    expect(first.runs).toHaveLength(1);
    expect(first.runs[0]).toMatchObject({ anchor: null, omitted: 0 });
    expect(first.runs[0]?.events).toHaveLength(1);
    expect(JSON.stringify(first)).not.toContain(foreign);
    for (let i = 0; i < activityLimits.events + 3; i++)
      store.appendEvent(id, a, "PLUGIN_TOOL_STARTED", { tool: "filesystem.read_file" });
    store.appendEvent(id, a, "KERNEL_FAILURE", { kind: "tool-error", tool: "private-tool-name" });
    store.appendEvent(id, a, "PLUGIN_TOOL_REQUESTED", {
      calls: Array(35).fill({ tool: "private-label" }),
    });
    const row = (await read()).agentActivity!.runs[0]!;
    expect(row.events).toHaveLength(activityLimits.events);
    expect(row.omitted).toBe(6);
    expect(row.events[0]?.kind).toBe("dispatched");
    expect(row.events.at(-2)).toMatchObject({ kind: "failed", tool: "other" });
    expect(row.events.at(-1)?.calls).toHaveLength(activityLimits.batch);
    expect(row.events.at(-1)?.count).toBe(35);
    expect(JSON.stringify(row)).not.toContain("private-");
    expect(
      agentActivitySchema.safeParse({
        omitted: 0,
        runs: [{ ...row, events: [{ ...row.events[0], tool: "untrusted" }] }],
      }).success,
    ).toBe(false);
    for (let i = 0; i < activityLimits.runs + 2; i++) {
      const r = child("explorer");
      store.appendEvent(id, r, "SUBAGENT_DISPATCHED", { role: "explorer", taskId });
      store.finishAgentRun(r, { status: "completed", wallTimeMs: 1 });
    }
    const bounded = (await read()).agentActivity!;
    expect(bounded.runs).toHaveLength(activityLimits.runs);
    expect(bounded.runs[0]?.id).toBe(a);
    expect(bounded.omitted).toBe(3);
    expect(affectsTaskRoute("PLUGIN_TOOL_STARTED")).toBe(true);
    expect(affectsTaskRoute("PLUGIN_TOOL_SUCCEEDED")).toBe(true);
    expect(affectsTaskRoute("LEASE_RENEWED")).toBe(false);
  } finally {
    await cleanup();
  }
});
