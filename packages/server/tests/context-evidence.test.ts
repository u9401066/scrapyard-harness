// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ToolObservation } from "@scrapyard/kernel";
import type { ToolScope } from "@scrapyard/plugins";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { projectEvidenceOutput, retainEvidence } from "../src/context/evidence.js";
import { createApp } from "../src/http/app.js";
import { createPlan, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
const open = () => createApp(fixture.settings, new FakePlanningModel());
beforeEach(async () => {
  fixture = await fixtureWorkspace();
  app = open();
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  await fixture.cleanup();
});
function begin(sessionId: string): ToolScope {
  const { store } = app.services;
  const agentRunId = store.createAgentRun({
    sessionId,
    role: "coder",
    modelId: "fixture",
    worktreePath: store.getSession(sessionId).worktreePath,
  });
  return { sessionId, agentRunId, role: "coder", groups: ["filesystem", "search", "shell", "git"] };
}
function observation(
  output: unknown,
  name = "filesystem.read_file",
  args: Record<string, unknown> = { path: "hello.txt" },
): ToolObservation {
  return { callId: randomUUID(), name, ok: true, arguments: args, output };
}
function save(scope: ToolScope, item: ToolObservation) {
  const result = retainEvidence(app.services.store, scope, item);
  if ("unavailable" in result) throw new Error(result.unavailable);
  return result;
}
function read(scope: ToolScope, file: string, options: Record<string, unknown> = {}) {
  const { integrations, pluginBus } = app.services;
  return integrations.scoped(pluginBus, scope).execute(
    {
      id: randomUUID(),
      name: "filesystem.read_file",
      group: "filesystem",
      arguments: { path: file, ...options },
    },
    {
      sessionId: scope.sessionId,
      agentRunId: scope.agentRunId,
      objective: "not an evidence record",
      systemPrompt: "synthetic-prompt",
      observations: [],
      artifacts: {},
    },
  );
}
const count = () =>
  app.services.store.database.prepare("SELECT count(*) AS n FROM context_evidence").get()?.n;

it("[context.evidence] migrates v8, reopens exact scoped evidence, pages and searches via the existing read tool and releases completed runs", async () => {
  const { id } = await app.services.engine.createSession("demo");
  await app.close();
  const old = new DatabaseSync(fixture.settings.databasePath);
  old.exec(`DROP TRIGGER clear_run_evidence; DROP TRIGGER clear_session_evidence;
    DROP TABLE context_evidence; DELETE FROM schema_migrations WHERE version>8;
    INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(8,0)`);
  old.close();
  app = open();
  const { engine, store } = app.services;
  expect(
    store.database.prepare("SELECT max(version) AS v FROM schema_migrations").get()?.v,
  ).toBeGreaterThan(8);
  await engine.submitPlan(id, createPlan());
  await engine.resolveApproval(id, true, engine.store.currentPlanSeq(id));
  const scope = begin(id);
  const before = store.listEvents(id);
  const text = "one\n" + "z".repeat(5000) + "\nneedle🐱\nlast";
  const item = observation(text);
  const ref = save(scope, item);
  expect(ref).toEqual({
    uri: expect.stringMatching(/^evidence:\/\/[0-9a-f]{32}$/),
    chars: text.length,
    digest: createHash("sha256").update(text).digest("hex"),
  });
  expect(save(scope, item)).toEqual(ref);
  expect(count()).toBe(1);
  expect(retainEvidence(store, scope, { ...item, output: "other" })).toEqual({
    unavailable: "conflict",
  });
  expect(await read(scope, ref.uri, { limit: 4 })).toMatchObject({
    content: "one\n",
    offset: 0,
    nextOffset: 4,
    truncated: true,
  });
  expect(await read(scope, ref.uri, { offset: 4, limit: 3 })).toMatchObject({
    content: "zzz",
    nextOffset: 7,
  });
  expect(await read(scope, ref.uri, { startLine: 3, endLine: 3 })).toMatchObject({
    content: "needle🐱",
    startLine: 3,
    nextOffset: null,
  });
  const page = await read(scope, ref.uri, { query: "needle", limit: 7 });
  expect(page).toMatchObject({ matched: true, content: "needle", nextOffset: 5011 });
  expect(await read(scope, ref.uri, { query: ".*" })).toMatchObject({
    matched: false,
    content: "",
  });
  expect(
    retainEvidence(store, scope, observation(page, "filesystem.read_file", { path: ref.uri })),
  ).toEqual({ unavailable: "evidence-read" });
  const result = { mode: "text", matches: [{ file: "lib.ts", line: 8, text: "a match" }] };
  const structured = save(
    scope,
    observation(result, "code_search.search", { query: "private-query" }),
  );
  expect(await read(scope, structured.uri)).toMatchObject({
    encoding: "json",
    content: JSON.stringify(result),
  });
  const terminal = save(
    scope,
    observation(
      {
        stdout: "10 passing",
        stderr: "one notice",
        timedOut: false,
        exitCode: 0,
        logPath: "/tmp/private-log",
        snapshot: "unused-snapshot",
        durationMs: 10,
      },
      "terminal.exec",
      { command: "npm", args: ["hidden-argument"] },
    ),
  );
  expect(await read(scope, terminal.uri)).toMatchObject({
    content: JSON.stringify({
      stdout: "10 passing",
      stderr: "one notice",
      exitCode: 0,
      timedOut: false,
    }),
  });
  const stored = JSON.stringify(store.database.prepare("SELECT * FROM context_evidence").all());
  expect(stored).not.toMatch(
    /private-query|hidden-argument|private-log|unused-snapshot|synthetic-prompt/,
  );
  expect(stored).not.toContain(fixture.root);
  expect(store.listEvents(id)).toEqual(before);
  await app.close();
  app = open();
  expect(await read(scope, ref.uri, { query: "last" })).toMatchObject({ content: "last" });
  app.services.integrations.set(id, "plugin", "scrapyard-code-search", false);
  await expect(read(scope, structured.uri)).rejects.toThrow("unavailable");
  app.services.store.finishAgentRun(scope.agentRunId, { status: "completed", wallTimeMs: 1 });
  expect(count()).toBe(0);
  await expect(read(scope, ref.uri)).rejects.toThrow("unavailable");
});

it("[context.isolation] fails closed on scope changes, unsafe outputs, guessed IDs, tampering, quotas and expiry", async () => {
  const { store, engine } = app.services;
  const session = await engine.createSession("demo");
  const other = await engine.createSession("demo");
  await engine.submitPlan(session.id, createPlan());
  await engine.resolveApproval(session.id, true, engine.store.currentPlanSeq(session.id));
  const scope = begin(session.id);
  const sibling = begin(session.id);
  const stale = begin(session.id);
  const foreign = begin(other.id);
  for (const item of [
    observation("secret", "mcp.call"),
    observation("body", "skills.activate"),
    observation("safe", "filesystem.read_file", { path: ".env.production" }),
    observation("safe", "filesystem.read_file", { path: "a/.git/config" }),
    observation("-----BEGIN PRIVATE KEY-----"),
    observation("Bearer synthetic-value"),
    observation("PATH=/usr/bin"),
    observation("password = abc"),
    observation("x\0y"),
    observation({ nested: { arguments: ["unsafe"] } }, "code_search.search"),
    observation({ nested: { apiKey: "hidden" } }, "code_search.search"),
    observation({ auth: { token: "hidden" } }, "code_search.search"),
    observation({ systemPrompt: "unsafe" }, "code_search.repo_map"),
    observation("x".repeat(131073)),
    observation(
      { stdout: "SAFE_KEY=hidden", stderr: "", exitCode: 0, timedOut: false },
      "terminal.exec",
    ),
    observation(
      { stdout: "raw output", stderr: "", exitCode: 0, timedOut: false },
      "terminal.exec",
      { foldMode: "raw" },
    ),
    { ...observation("safe"), ok: false, error: "not retained" },
  ])
    expect(retainEvidence(store, scope, item)).toHaveProperty("unavailable");
  expect(count()).toBe(0);
  expect(
    projectEvidenceOutput(
      observation(
        {
          stdout: "\x1b[31mfailed\x1b[0m",
          stderr: "",
          timedOut: false,
          exitCode: 1,
          logPath: "private-log",
        },
        "terminal.exec",
      ),
    ),
  ).toEqual({ stdout: "failed", stderr: "", timedOut: false, exitCode: 1 });
  expect(
    projectEvidenceOutput(
      observation(
        { stdout: "password=hidden", stderr: "", timedOut: false, exitCode: 1 },
        "terminal.exec",
      ),
    ),
  ).toBeUndefined();
  await fs.writeFile(path.join(session.worktreePath, ".env.fake"), "test-only");
  await fs.symlink(".env.fake", path.join(session.worktreePath, "alias.txt"));
  await expect(read(scope, "alias.txt")).rejects.toThrow("sensitive");
  expect(await read(scope, "hello.txt")).toBe("hello\n");
  await expect(read(scope, "hello.txt", { offset: 0 })).rejects.toThrow("evidence");
  vi.useFakeTimers();
  const { uri } = save(scope, observation("public info"));
  for (const bad of [
    sibling,
    foreign,
    { ...scope, sessionId: other.id },
    { ...scope, role: "explorer" as const },
    { ...scope, groups: [] },
    { ...scope, toolNames: ["filesystem.list_dir"] },
  ])
    await expect(read(bad, uri)).rejects.toThrow();
  for (const bad of [
    "evidence://bad",
    "evidence://" + "f".repeat(32),
    "./" + uri,
    uri + "/../hello.txt",
    "EVIDENCE://malformed",
  ])
    await expect(read(scope, bad)).rejects.toThrow("unavailable");
  await expect(read(scope, uri, { limit: 4097 })).rejects.toThrow();
  const moved = save(stale, observation("another run"));
  store.updateAgentRunWorktree(stale.agentRunId, other.worktreePath);
  await expect(read(stale, moved.uri)).rejects.toThrow("unavailable");
  expect(retainEvidence(store, stale, observation("new"))).toHaveProperty("unavailable");
  store.database
    .prepare("UPDATE context_evidence SET content=? WHERE agent_run_id=?")
    .run("bad content", scope.agentRunId);
  await expect(read(scope, uri)).rejects.toThrow("integrity");
  for (let i = 0; i < 8; i++) save(sibling, observation("x".repeat(131072)));
  expect(retainEvidence(store, sibling, observation("more"))).toEqual({ unavailable: "capacity" });
  await vi.advanceTimersByTimeAsync(30 * 60_000 + 1);
  expect(count()).toBe(0);
  await expect(read(scope, uri)).rejects.toThrow("unavailable");
});

it("[context.index] finds unlisted evidence by literal query without exposing content, revoked tools or other runs", async () => {
  const { engine, integrations, store } = app.services;
  const { id } = await engine.createSession("demo");
  const scope = begin(id);
  const a = save(scope, observation("needle | hidden A"));
  const b = save(scope, observation("second needle | hidden B", "code_search.search"));
  const sibling = begin(id);
  save(sibling, observation("needle | hidden C"));
  const index = "evidence://index";
  const first = await read(scope, index, { query: "needle", limit: 1 });
  expect(first).toMatchObject({ total: 2, nextOffset: 1, matches: [{ uri: a.uri, offset: 0 }] });
  expect(JSON.stringify(first)).not.toContain("hidden");
  expect(await read(scope, index, { query: "needle", offset: 1 })).toMatchObject({
    total: 2,
    nextOffset: null,
    matches: [{ uri: b.uri, offset: 7 }],
  });
  expect(await read(scope, index, { query: ".*" })).toMatchObject({ total: 0 });
  integrations.set(id, "plugin", "scrapyard-code-search", false);
  expect(await read(scope, index)).toMatchObject({ total: 1, matches: [{ uri: a.uri }] });
  store.database
    .prepare("UPDATE context_evidence SET digest='corrupt' WHERE agent_run_id=?")
    .run(scope.agentRunId);
  await expect(read(scope, index)).rejects.toThrow("integrity");
});
