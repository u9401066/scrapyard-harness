// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app.js";
import { FakePlanningModel, fixtureWorkspace, helloPatch } from "./helpers.js";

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
it("[work.environment] keeps immutable recipes and receipts tied to exact member versions", async () => {
  const { item, id } = await seed();
  await post(item);
  const req = {
    id,
    repoId: "demo",
    action: "environment",
    recipe: "test",
    seconds: 30,
    version: 0,
  };
  await post({ ...req, seconds: 99999 }, 400);
  await post({ ...req, command: "bad" }, 400);
  await post(req);
  await post(req, 409);
  const check = {
    id,
    repoId: "demo",
    action: "verify",
    version: 1,
    approved: true,
    downloads: false,
  };
  await post({ ...check, approved: false }, 400);
  await post({ ...check, repoId: "web" }, 409);
  await post(check);
  await post({ ...req, recipe: "build-test", version: 1 });
  await app.close();
  app = make();
  const data = await post({ action: "read" });
  expect(data.items[0].members[0].environments).toMatchObject([
    { version: 2, recipe: "build-test", receipt: null },
    {
      version: 1,
      recipe: "test",
      receipt: { sha: item.members[0]!.sha, stage: "recipe", downloads: false },
    },
  ]);
  expect(data.items[0].members[1].environments).toEqual([]);
});
it("[work.access] enforces reference membership for planning and execution", async () => {
  const { id, item } = await seed();
  const members = item.members.map((m, i) => ({ ...m, referenceOnly: i === 1 }));
  await post({ ...item, members: members.slice(1) }, 409);
  const a = await post({ ...item, members });
  expect(a.items[0].members[1].referenceOnly).toBe(true);
  await post(item, 409);
  const member = { id, repoId: "web" };
  await post({ ...member, action: "start", approved: true }, 409);
  await post({ ...member, action: "environment", version: 0, recipe: "test", seconds: 60 }, 409);
  await post({ ...member, action: "verify", version: 1, approved: true, downloads: false }, 409);
  expect(app.services.store.listSessions()).toHaveLength(0);
});
it("[work.handoff] gates dependent planning on signed delivery and invalidates acceptance on a later patch", async () => {
  const { item, id } = await seed();
  const { engine, store } = app.services;
  const start = { action: "start", id, repoId: "web", approved: true };
  await post({ ...item, leadRepoId: "other" }, 409);
  await post({ ...item, leadRepoId: "demo" });
  await post(start, 409);
  const sign = {
    action: "deliver",
    id,
    repoId: "demo",
    note: "API v2",
    approved: true,
    revision: "0".repeat(64),
  };
  await post(sign, 409);
  async function finish(repoId: string) {
    const w = await post({ ...start, repoId });
    const m = w.items[0].members.find((member: { repoId: string }) => member.repoId === repoId);
    const sid = m.sessionId;
    await vi.waitFor(() => expect(store.getSession(sid).status).toBe("WAITING_APPROVAL"));
    await engine.resolveApproval(sid, true);
    const run = store.getOrchestratorRunId(sid),
      task = store.claimReadyTask(sid, run, 30000)!;
    store.updateTask(task.id, sid, "DONE", run);
    const b = await post({ action: "read" });
    const review = b.items[0].members.find(
      (member: { repoId: string }) => member.repoId === repoId,
    ).review;
    await post({ ...sign, repoId, revision: review.revision });
    return sid;
  }
  const lead = await finish("demo");
  const generation = vi.spyOn(model, "generatePlan");
  const accept = { action: "accept", id, revision: sign.revision, approved: true };
  await post(accept, 409);
  await finish("web");
  expect(generation.mock.calls[0]?.[0]).toContain("API v2");
  const { revision } = (await post({ action: "read" })).items[0];
  expect((await post({ ...accept, revision })).items[0].accepted).toBe(true);
  expect((await engine.applyPatch(lead, helloPatch())).ok).toBe(true);
  await post({ ...accept, revision }, 409);
  expect((await post({ action: "read" })).items[0].accepted).toBe(false);
});
