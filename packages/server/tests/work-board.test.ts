// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let f: Awaited<ReturnType<typeof fixtureWorkspace>>, app: ReturnType<typeof createApp>;
const model = new FakePlanningModel();
const make = () => createApp(f.settings, model);
beforeEach(async () => {
  f = await fixtureWorkspace();
  app = make();
});
afterEach(async () => {
  await app.close();
  await f.cleanup();
  vi.restoreAllMocks();
});
const post = async (payload: object, status = 200) => {
  const r = await app.inject({ url: "/v1/workspace/projects/work", method: "POST", payload });
  expect(r.statusCode).toBe(status);
  return r.json();
};
async function seed() {
  const demo = await app.inject({
    method: "POST",
    url: "/v1/workspace/projects/source",
    payload: { action: "demo", name: "web", approved: true },
  });
  const sha = demo.json().sha;
  const api = await app.services.backend.headSha(f.repoPath);
  const projectId = randomUUID(),
    id = randomUUID();
  const project = { action: "project", name: "Shop", id: projectId, repoIds: ["demo", "web"] };
  await post(project);
  const item = {
    id,
    projectId,
    action: "create",
    objective: "Login",
    acceptance: "Check both",
    members: [
      { repoId: "demo", base: "head", sha: api },
      { repoId: "web", base: "head", sha },
    ],
  };
  return { project, item, id };
}
it("[work.identity] preserves item membership across retry, restart and group edits without attributing older sessions", async () => {
  const unrelated = await app.services.engine.createSession("demo");
  const { project, item, id } = await seed();
  await post({ ...project, name: "Changed" }, 409);
  await post({ ...item, members: [] }, 400);
  await post({ ...item, members: [{ ...item.members[0], sha: "0".repeat(40) }] }, 409);
  await post({ ...item, members: [{ ...item.members[0], repoId: "other" }] }, 409);
  const generation = vi.spyOn(model, "generatePlan");
  await post(item);
  await post(item);
  await post({ ...item, objective: "other" }, 409);
  expect(generation).not.toHaveBeenCalled();
  const start = { action: "start", id, repoId: "demo", approved: true };
  await post({ ...start, approved: false }, 400);
  const [a, b] = await Promise.all([post(start), post(start)]);
  expect(a).toEqual(b);
  const sid = a.items[0].members[0].sessionId;
  expect(sid).not.toBe(unrelated.id);
  expect(a.items[0].members[1].sessionId).toBeNull();
  await app.close();
  app = make();
  expect(await post(start)).toEqual(a);
  const c = await post({ ...start, repoId: "web" });
  expect(c.items[0].members[1].sessionId).not.toBe(sid);
  await vi.waitFor(() => expect(generation).toHaveBeenCalledTimes(2));
  const sessions = app.services.store.listSessions();
  expect(new Set(sessions.map((s) => s.worktreePath)).size).toBe(3);
  const hub = (await app.inject({ url: "/v1/workspace/tasks" })).json();
  expect(hub.tasks.filter((t: { workId: string }) => t.workId === id)).toHaveLength(2);
  expect(hub.tasks.find((t: { id: string }) => t.id === sid)).toMatchObject({
    projectName: "Shop",
    workId: id,
  });
  expect(JSON.stringify(c)).not.toContain(f.root);
});
