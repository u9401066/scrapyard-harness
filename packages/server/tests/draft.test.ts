// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { maxDraftLength, sessionDraftSchema } from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { SCHEMA_VERSION } from "../src/store/schema.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
const open = () =>
  createApp({ ...fixture.settings, apiToken: "draft-fixture" }, new FakePlanningModel());
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  fixture = await fixtureWorkspace();
  app = open();
});
afterEach(async () => {
  await app.close();
  await fixture.cleanup();
});

async function pair() {
  const { code, proof } = (await app.inject({ method: "POST", url: "/v1/web/pair" })).json();
  WebAccess.approve(app.services.store.database, code);
  const device = await app.inject({
    method: "POST",
    url: "/v1/web/redeem",
    payload: { proof },
  });
  return { authorization: `Bearer ${device.json().token}` };
}

it("[drafts.sync] migrates existing sessions, rejects competing writes and preserves clears across restart", async () => {
  const { id } = await app.services.engine.createSession("demo");
  const url = `/v1/sessions/${id}/draft`;
  const events = app.services.store.listEvents(id);
  const first = await pair();
  const second = await pair();
  // Simulate an existing v7 workspace with paired devices and no drafts table.
  await app.close();
  const old = new DatabaseSync(fixture.settings.databasePath);
  old.exec(`DROP TRIGGER clear_run_evidence;
    DROP TRIGGER clear_session_evidence;
    DROP TABLE context_evidence;
    DROP TABLE session_drafts;
    DELETE FROM schema_migrations WHERE version > 7;
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (7, 0)`);
  old.close();
  app = open();
  expect(SCHEMA_VERSION).toBeGreaterThan(7);
  expect(
    app.services.store.database.prepare("SELECT count(*) AS n FROM context_evidence").get()?.n,
  ).toBe(0);
  expect(
    app.services.store.database.prepare("SELECT max(version) AS v FROM schema_migrations").get()?.v,
  ).toBe(SCHEMA_VERSION);
  const read = async () =>
    sessionDraftSchema.parse((await app.inject({ url, headers: second })).json());
  const save = (version: number, content: string) =>
    app.inject({
      method: "POST",
      url,
      headers: first,
      payload: { version, content },
    });
  expect(await read()).toEqual({ sessionId: id, version: 0, content: "" });
  expect((await save(1, "unseen")).statusCode).toBe(409);

  const peer = open();
  try {
    for (const version of [0, 1]) {
      const attempts = await Promise.all([
        save(version, "private A"),
        peer.inject({
          method: "POST",
          url,
          headers: second,
          payload: { version, content: "private B" },
        }),
      ]);
      expect(attempts.map((res) => res.statusCode).sort()).toEqual([200, 409]);
      const winner = attempts.find((res) => res.statusCode === 200)!;
      expect(winner.headers["cache-control"]).toContain("no-store");
      const conflict = attempts.find((res) => res.statusCode === 409)!;
      expect(conflict.body).not.toContain("private");
      expect(conflict.headers["cache-control"]).toContain("no-store");
      expect(await read()).toEqual({
        sessionId: id,
        version: version + 1,
        content: winner.json().content,
      });
    }
  } finally {
    await peer.close();
  }
  const content = "  private\n草稿\u0000保留這段  ";
  expect((await save(2, content)).statusCode).toBe(200);
  await app.close();
  app = open();
  expect(await read()).toEqual({ sessionId: id, version: 3, content });
  expect((await save(3, "")).json()).toEqual({
    sessionId: id,
    version: 4,
    content: "",
  });
  await app.close();
  app = open();
  for (const stale of [0, 3]) expect((await save(stale, "resurrect")).statusCode).toBe(409);
  expect(await read()).toEqual({ sessionId: id, version: 4, content: "" });
  expect(app.services.store.listEvents(id)).toEqual(events);
});

it("[drafts.access] confines unsent text to the paired conversation endpoint and honors revocation", async () => {
  const headers = await pair();
  const chat = (
    await app.inject({
      method: "POST",
      url: "/v1/sessions",
      headers,
      payload: {},
    })
  ).json();
  expect(chat.executionMode).toBe("CHAT_ONLY");
  const other = await app.services.engine.createSession("demo");
  const prefix = `/v1/sessions/${chat.id}`;
  const url = `${prefix}/draft`;
  const events = app.services.store.listEvents(chat.id);
  const post = (payload: object) => app.inject({ method: "POST", url, headers, payload });
  const value = {
    version: 0,
    content: "private-draft".padEnd(maxDraftLength, " "),
  };
  const denied = await app.inject({ url });
  expect(denied.statusCode).toBe(401);
  expect(denied.headers["cache-control"]).toContain("no-store");
  expect((await app.inject({ method: "POST", url, payload: value })).statusCode).toBe(401);
  for (const input of [
    { version: -1 },
    { version: 0.5 },
    { version: "0" },
    { content: null },
    { content: `${value.content}x` },
    { sessionId: other.id },
    { attachments: [] },
  ]) {
    const invalid = await post({ ...value, ...input });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).not.toContain("private-draft");
  }
  expect((await post(value)).statusCode).toBe(200);
  expect((await app.inject({ url: `${url}?sessionId=${other.id}`, headers })).statusCode).toBe(400);
  const read = await app.inject({ url, headers });
  expect(read.headers["cache-control"]).toContain("no-store");
  expect(read.json()).toEqual({
    sessionId: chat.id,
    version: 1,
    content: value.content,
  });
  expect((await app.inject({ url: `/v1/sessions/${other.id}/draft`, headers })).json()).toEqual({
    sessionId: other.id,
    version: 0,
    content: "",
  });
  const missing = `/v1/sessions/${randomUUID()}/draft`;
  expect((await app.inject({ url: missing, headers })).statusCode).toBe(404);
  expect(
    (
      await app.inject({
        method: "POST",
        url: missing,
        headers,
        payload: value,
      })
    ).statusCode,
  ).toBe(404);
  expect((await app.inject({ url: "/v1/drafts", headers })).statusCode).toBe(401);
  for (const path of ["/v1/sessions", prefix, `${prefix}/messages`]) {
    const visible = await app.inject({ url: path, headers });
    expect(visible.statusCode).toBe(200);
    expect(visible.body).not.toContain("private-draft");
  }
  expect(app.services.store.listEvents(chat.id)).toEqual(events);
  await app.inject({ method: "DELETE", url: "/v1/web/device", headers });
  expect((await app.inject({ url, headers })).statusCode).toBe(401);
  expect((await post({ version: 1, content: "" })).statusCode).toBe(401);
  expect((await app.inject({ url, headers: await pair() })).json()).toEqual(read.json());
});
