// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
let id: string, headers: { authorization: string };
function open() {
  return createApp(fixture.settings, new FakePlanningModel());
}
beforeEach(async () => {
  fixture = await fixtureWorkspace();
  fixture.settings.apiToken = "mock";
  app = open();
  id = (await app.services.engine.createSession("demo")).id;
  headers = {
    authorization: "Bearer " + new WebAccess(app.services.store.database).issueDevice().token,
  };
});
afterEach(async () => {
  await app.close();
  await fixture.cleanup();
});
const call = (body?: object, session = id) =>
  app.inject({
    url: "/v1/sessions/" + session + (body ? "/context-policy" : "/context"),
    headers,
    method: body ? "POST" : "GET",
    ...(body ? { payload: body } : {}),
  });
const save = { action: "set", version: 0, profile: "preserve", inherit: false };
it("[context.policy] separates sessions, rejects injected hooks, serializes writes and restores defaults after restart", async () => {
  const other = (await app.services.engine.createSession()).id;
  expect((await call()).json().policy).toMatchObject({
    profile: "balanced",
    version: 0,
    inherit: true,
  });
  for (const body of [
    { ...save, executable: "echo denied" },
    { ...save, profile: "passthrough" },
    { ...save, sessionId: other },
    { ...save, version: -1 },
  ])
    expect((await call(body)).statusCode).toBe(400);
  const writes = await Promise.all([call(save), call(save)]);
  expect(writes.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect((await call(undefined, other)).json().policy.profile).toBe("balanced");
  await app.close();
  app = open();
  const current = (await call()).json().policy;
  expect(current).toMatchObject({ profile: "preserve", inherit: false, version: 1 });
  expect((await call({ action: "reset", version: 1 })).json().policy).toMatchObject({
    profile: "balanced",
    version: 2,
    inherit: true,
  });
  expect(
    app.services.store.listEvents(id).filter((e) => e.eventType === "CONTEXT_POLICY_CHANGED"),
  ).toHaveLength(2);
  new WebAccess(app.services.store.database).forget(headers.authorization.slice(7));
  expect((await call({ ...save, version: 2 })).statusCode).toBe(401);
});
it("[context.cancel] cancels only the pending request shown to this workspace, never a newer one", async () => {
  const queue = async () => {
    await app.services.multiAgent.compactNow(id);
    return (await call()).json().pendingRequest;
  };
  const first = await queue(),
    second = await queue();
  expect(second).toBeGreaterThan(first);
  expect((await call({ action: "cancel", requestSeq: first })).statusCode).toBe(409);
  const reply = await call({ action: "cancel", requestSeq: second });
  expect(reply.statusCode).toBe(200);
  expect(reply.json()).toMatchObject({ pending: false, skipped: "cancelled" });
  expect((await call({ action: "cancel", requestSeq: second })).statusCode).toBe(409);
  expect((await call()).json().totals.manual).toBe(0);
  expect((await call({ action: "reset", version: 0 }, randomUUID())).statusCode).toBe(404);
});
