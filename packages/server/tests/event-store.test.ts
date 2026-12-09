import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventStore } from "../src/store/event-store.js";
import { createPlan, fixtureWorkspace } from "./helpers.js";

describe("EventStore", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("reopens an append-only event stream after process-style restart", async () => {
    const sessionId = randomUUID();
    const worktreePath = path.join(fixture.settings.worktreeRoot, sessionId);
    await fs.mkdir(worktreePath, { recursive: true });
    const store = new EventStore(fixture.settings.databasePath);
    store.initialize();
    const created = store.createSession({
      id: sessionId,
      repoId: "demo",
      repoPath: fixture.repoPath,
      worktreePath,
      externalChatId: "chat-1",
    });
    const runId = store.getOrchestratorRunId(sessionId);
    store.recordPlan(sessionId, runId, createPlan());
    store.close();

    const restarted = new EventStore(fixture.settings.databasePath);
    restarted.initialize();
    const session = restarted.getSession(sessionId);
    const events = restarted.listEvents(sessionId);
    expect(session.externalChatId).toBe("chat-1");
    expect(session.status).toBe("WAITING_APPROVAL");
    expect(session.version).toBe(created.event.sessionSeq + 1);
    expect(events.map((event) => event.eventType)).toEqual(["SESSION_CREATED", "PLAN_CREATED"]);
    expect(events.every((event, index) => event.sessionSeq === index + 1)).toBe(true);
    expect(restarted.listTasks(sessionId)).toHaveLength(1);
    restarted.close();
  });

  it("rejects a stale session version without mutating events", () => {
    const sessionId = randomUUID();
    const store = new EventStore(fixture.settings.databasePath);
    store.initialize();
    const { session, event } = store.createSession({
      id: sessionId,
      repoId: "demo",
      repoPath: fixture.repoPath,
      worktreePath: "/tmp/worktree",
    });
    const runId = store.getOrchestratorRunId(session.id);
    store.appendEvent(session.id, runId, "FAILED", { reason: "first" });
    expect(() =>
      store.appendEvent(
        session.id,
        runId,
        "FAILED",
        { reason: "stale" },
        { expectedVersion: event.sessionSeq },
      ),
    ).toThrow(/expected 1/);
    expect(store.listEvents(session.id)).toHaveLength(2);
    store.close();
  });

  it("migrates a version-one agent/task schema before lease indexing", async () => {
    await fs.mkdir(path.dirname(fixture.settings.databasePath), { recursive: true });
    const database = new DatabaseSync(fixture.settings.databasePath);
    database.exec(`
      CREATE TABLE agent_runs (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, parent_run_id TEXT,
        role TEXT NOT NULL, worktree_path TEXT, model_id TEXT NOT NULL,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        cached_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        wall_time_ms INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, assigned_run_id TEXT,
        title TEXT NOT NULL, status TEXT NOT NULL, artifact_json TEXT,
        attempt INTEGER NOT NULL DEFAULT 0, error TEXT, updated_at INTEGER NOT NULL
      );
    `);
    database.close();

    const store = new EventStore(fixture.settings.databasePath);
    expect(() => store.initialize()).not.toThrow();
    const agentColumns = store.database.prepare("PRAGMA table_info(agent_runs)").all() as {
      name: string;
    }[];
    const taskColumns = store.database.prepare("PRAGMA table_info(tasks)").all() as {
      name: string;
    }[];
    expect(agentColumns.map(({ name }) => name)).toEqual(
      expect.arrayContaining(["lease_expires_at", "last_heartbeat_at"]),
    );
    expect(taskColumns.map(({ name }) => name)).toContain("lease_expires_at");
    store.close();
  });
});
