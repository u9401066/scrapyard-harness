// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { projectNavigationSchema } from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { workspaceUpdates } from "../src/http/workspace-updates.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace, helloPatch } from "./helpers.js";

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
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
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
it("[work.navigation] projects explicit session links without repository guesses or private work content", async () => {
  const url = "/v1/workspace/projects/navigation";
  const access = new WebAccess(app.services.store.database);
  const key = access.issueDevice().token;
  const navigation = async () => {
    const response = await app.inject({ url, headers: { authorization: "Bearer " + key } });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toContain("no-store");
    return response.json();
  };
  expect(access.accepts(key, "GET", url)).toBe(true);
  expect(access.accepts(key, "POST", url)).toBe(false);
  expect(access.accepts(access.issueDevice("observer").token, "GET", url)).toBe(false);
  expect(await navigation()).toEqual([]);
  const { item, project, id } = await seed();
  await post(item);
  const unrelated = await app.services.engine.createSession("demo");
  const empty = { ...project, id: randomUUID() };
  const feed = workspaceUpdates(app.services.store, unrelated.id);
  try {
    feed.read();
    await post(empty);
    await vi.waitFor(() => expect(feed.readableLength).toBeGreaterThan(0));
    const change = feed.read().toString();
    expect(change).toContain('"projectCatalog":true');
    expect(change).not.toContain(empty.id);
    expect(change).not.toContain(empty.name);
    await post({
      ...empty,
      name: "Second",
      expected: { name: empty.name, repoIds: empty.repoIds },
      action: "updateProject",
    });
    await vi.waitFor(() => expect(feed.readableLength).toBeGreaterThan(0));
    expect(feed.read().toString()).toContain('"projectCatalog":true');
    const start = { action: "start", id, approved: true };
    await post({ ...start, repoId: "web" });
    const board = await post({ ...start, repoId: "demo" });
    const ids = board.items[0].members.map((m: { sessionId: string }) => m.sessionId);
    await vi.waitFor(() => expect(feed.readableLength).toBeGreaterThan(0));
    expect(feed.read().toString()).toContain('"projectCatalog":true');
    expect(await navigation()).toEqual([
      { id: empty.id, name: "Second", repoIds: empty.repoIds, sessionIds: [] },
      {
        id: project.id,
        name: project.name,
        repoIds: project.repoIds,
        sessionIds: expect.arrayContaining(ids),
      },
    ]);
    const rows = await navigation();
    const links = rows[1].sessionIds;
    expect(links).toHaveLength(2);
    expect(links).not.toContain(unrelated.id);
    expect(projectNavigationSchema.safeParse([...rows, rows[0]]).success).toBe(false);
    expect(
      projectNavigationSchema.safeParse([{ ...rows[0], sessionIds: links }, rows[1]]).success,
    ).toBe(false);
    access.forget(key);
    expect(access.accepts(key, "GET", url)).toBe(false);
  } finally {
    feed.destroy();
  }
});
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
    await engine.resolveApproval(sid, true, engine.store.currentPlanSeq(sid));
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
it("[work.github] scopes device grants, backs off and shares only the reviewed link", async () => {
  vi.stubEnv("SCRAPYARD_GITHUB_APP_CLIENT_ID", "test-client");
  await app.close();
  app = make();
  const { id, item } = await seed();
  await post(item);
  const access = new WebAccess(app.services.store.database);
  const key = access.issueDevice().token,
    second = access.issueDevice().token;
  const call = async (payload: object, status = 200, device = key) => {
    const r = await app.inject({
      method: "POST",
      url: "/v1/workspace/projects/github",
      payload,
      headers: device ? { authorization: "Bearer " + device } : {},
    });
    expect(r.statusCode).toBe(status);
    expect(r.body).not.toMatch(/never-send|refresh_token|device_code|access_token/);
    return r.json();
  };
  const url = "https://github.com/owner/repo/pull/123";
  const preview = { action: "preview", id, url };
  const clock = vi.spyOn(Date, "now");
  let now = Date.now();
  clock.mockImplementation(() => now);
  let allowed = false;
  const fake = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        verification_uri: "https://github.com/login/device",
        device_code: "never-send-code",
        user_code: "TEST-TEST",
        expires_in: 900,
        interval: 5,
      }),
    )
    .mockResolvedValueOnce(Response.json({ error: "slow_down" }))
    .mockResolvedValueOnce(
      Response.json({
        access_token: "never-send-token",
        token_type: "bearer",
        refresh_token: "never-send-refresh",
        expires_in: 300,
      }),
    )
    .mockImplementation(async (address: string, init: RequestInit) => {
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer never-send-token");
      if (address.includes("/user/installations?"))
        return Response.json({ installations: [{ id: 1, account: { login: "owner" } }] });
      if (address.includes("/repositories?"))
        return Response.json({ repositories: allowed ? [{ full_name: "owner/repo" }] : [] });
      if (address === "https://api.github.com/repos/owner/repo/pulls/123")
        return Response.json({
          html_url: url,
          title: "private-title",
          state: "closed",
          merged: true,
          body: "never-send-body",
        });
      throw Error("Unexpected request");
    });
  vi.stubGlobal("fetch", fake);
  const status = { action: "status" },
    poll = { action: "poll" };
  await call(status, 401, "");
  expect(await call({ action: "begin" })).toMatchObject({ status: "pending", code: "TEST-TEST" });
  expect(await call(status, 200, second)).toEqual({ status: "idle" });
  await call(poll);
  expect(fake).toHaveBeenCalledTimes(1);
  now += 5000;
  expect((await call(poll)).wait).toBe(10);
  now += 10000;
  expect((await call(poll)).status).toBe("connected");
  await call({ ...preview, url: "https://github.com.evil.example/owner/repo/issues/1" }, 400);
  await call(preview, 409);
  allowed = true;
  const result = (await call(preview)).preview;
  expect(result).toMatchObject({ state: "merged", title: "private-title" });
  const share = { ...preview, action: "share", proof: result.proof, approved: true };
  await call(share, 409, second);
  await call({ ...share, id: randomUUID() }, 409);
  await call(share);
  await call(share, 409);
  const board = await post({ action: "read" });
  expect(board.items[0].github).toEqual([{ url, state: "merged", checkedAt: now }]);
  expect(JSON.stringify(board)).not.toContain("private-title");
  now += 301000;
  await call(preview, 409);
  await call({ ...preview, action: "unlink", approved: true });
  expect((await post({ action: "read" })).items[0].github).toEqual([]);
  access.forget(key);
  await call(status, 401);
});
it("[work.compose] atomically applies a recipe to one pending plan and dispatches the chosen execution profile", async () => {
  await app.close();
  app = createApp({ ...f.settings, executionProfile: "thorough" }, model, new FakeAgentModel());
  const { id, item } = await seed();
  await post(item);
  const data = await post({ action: "start", id, repoId: "demo", approved: true });
  const sessionId = data.items[0].members[0].sessionId;
  const { engine, store } = app.services;
  await vi.waitFor(() => expect(store.getSession(sessionId).status).toBe("WAITING_APPROVAL"));
  const request = async (payload: object, code = 200) => {
    const r = await app.inject({
      method: "POST",
      url: "/v1/workspace/recipes",
      payload: { sessionId, ...payload },
    });
    expect(r.statusCode).toBe(code);
    return r.json();
  };
  const original = await request({ action: "list" });
  const saved = await request({
    action: "save",
    title: "Compact",
    revision: original.revision,
    spec: { ...original.current, minimal: true },
  });
  expect(saved.execution.editable).toBe(true);
  const compose = {
    action: "compose",
    approved: true,
    id: saved.items[0].id,
    execution: { strong: false, profile: "fast" },
    revision: saved.revision,
  };
  await request({ ...compose, execution: { strong: true, profile: "fast" } }, 409);
  await request({ ...compose, revision: original.revision }, 409);
  expect(store.workExecution(sessionId).profile).toBe("inherit");
  const result = await request(compose);
  expect(result.current.minimal).toBe(true);
  expect(result.execution.current.profile).toBe("fast");
  expect(store.getSession(sessionId).workflowMode).toBe("PLAN");
  await engine.resolveApproval(sessionId, true, engine.store.currentPlanSeq(sessionId));
  await request({ ...compose, revision: (await request({ action: "list" })).revision }, 409);
  const run = await app.services.multiAgent.executeReadyTasks(sessionId);
  expect(run.profile).toBe("fast");
  expect(run.completedTaskIds).toHaveLength(1);
  expect(store.listAgentRuns(sessionId).some((a) => a.role === "verifier")).toBe(true);
  expect(store.listAgentRuns(sessionId).some((a) => a.role === "explorer")).toBe(false);
  expect(store.listCheckpoints(sessionId).length).toBeGreaterThan(0);
});

async function conversation() {
  const { store, engine } = app.services;
  const { id: sessionId } = await engine.createSession();
  const run = store.getOrchestratorRunId(sessionId);
  store.appendEvent(sessionId, run, "SESSION_CHAT", {
    role: "user",
    content: "Unselected private idea",
  });
  const { seq: throughSeq } = store.appendEvent(sessionId, run, "SESSION_CHAT", {
    role: "assistant",
    content: "Alternative design",
  });
  return {
    action: "promote",
    id: randomUUID(),
    sessionId,
    throughSeq,
    approved: true,
    objective: "Reviewed timer",
    acceptance: "Ticks once per second",
    target: { kind: "fresh", name: "計時器", repoId: "timer" },
  };
}

it("[work.navigation.promote] refreshes the same chat across clients after the membership transaction commits", async () => {
  const { project, item } = await seed();
  const req = await conversation();
  const target = {
    kind: "project",
    projectId: project.id,
    repoId: "demo",
    sha: item.members[0]?.sha,
  };
  const { store } = app.services;
  const clients = [workspaceUpdates(store, req.sessionId), workspaceUpdates(store)];
  const navigation = async () =>
    (await app.inject({ url: "/v1/workspace/projects/navigation" })).json();
  try {
    for (const stream of clients) stream.read();
    expect((await navigation())[0].sessionIds).toEqual([]);
    await post({ ...req, target });
    for (const stream of clients) {
      await vi.waitFor(() => expect(stream.readableLength).toBeGreaterThan(0));
      const update = stream.read().toString();
      expect(update).toContain('"projectCatalog":true');
      expect(update).toContain('"catalog":true');
      expect(update).not.toContain(req.sessionId);
      expect(update).not.toContain(req.objective);
      expect((await navigation())[0]).toEqual({
        id: project.id,
        name: project.name,
        repoIds: project.repoIds,
        sessionIds: [req.sessionId],
      });
    }
  } finally {
    for (const stream of clients) stream.destroy();
  }
});

it("[work.promote] preserves one conversation and starts only an explicitly requested plan from reviewed context", async () => {
  const req = await conversation();
  const { sessionId } = req;
  const generation = vi.spyOn(model, "generatePlan");
  const [board, again] = await Promise.all([post(req), post(req)]);
  expect(again).toEqual(board);
  expect(board.projects).toHaveLength(1);
  expect(board.items).toMatchObject([
    { id: req.id, projectId: board.projects[0].id, members: [{ sessionId, repoId: "timer" }] },
  ]);
  const session = app.services.store.getSession(sessionId);
  expect(session.workflowMode).toBe("PLAN");
  expect(await readFile(path.join(session.worktreePath, "README.md"), "utf8")).toBe("# timer\n");
  expect(await app.services.backend.headSha(session.worktreePath)).toBe(
    board.items[0].members[0].sha,
  );
  expect(app.services.store.sessionMessages(sessionId).messages).toHaveLength(2);
  const hub = (await app.inject({ url: "/v1/workspace/tasks" })).json();
  expect(hub.tasks).toMatchObject([
    { id: sessionId, workId: req.id, projectName: "計時器", state: "IDLE" },
  ]);
  await post({ ...req, objective: "Changed" }, 409);
  await post({ ...req, id: randomUUID() }, 409);
  await app.close();
  app = make();
  expect(await post(req)).toEqual(board);
  expect(generation).not.toHaveBeenCalled();
  await app.services.engine.generatePlan(sessionId, "Plan it");
  const summary = generation.mock.calls[0]?.[1];
  expect(summary).toContain(req.objective);
  expect(summary).toContain(req.acceptance);
  expect(summary).not.toContain("Unselected private idea");
  expect(summary).not.toContain("Alternative design");
});

it("[work.promote.guard] requires a reviewed chat, authorized target and pinned project member before binding", async () => {
  const { project, item } = await seed();
  const req = await conversation();
  const { sessionId } = req;
  const target = {
    kind: "project",
    projectId: project.id,
    repoId: "demo",
    sha: item.members[0]!.sha,
  };
  await post({ ...req, approved: false }, 400);
  await post({ ...req, throughSeq: req.throughSeq - 1 }, 409);
  await post({ ...req, target: { ...req.target, repoId: "../other" } }, 400);
  await post({ ...req, target: { ...req.target, repoId: "demo" } }, 409);
  await post({ ...req, target: { ...target, sha: "0".repeat(40) } }, 409);
  await post({ ...req, target: { ...target, projectId: randomUUID() } }, 409);
  expect(app.services.store.getConversation(sessionId).executionMode).toBe("CHAT_ONLY");
  expect((await post({ ...req, target })).items).toMatchObject([
    { projectId: project.id, members: [{ sessionId }] },
  ]);
  const other = await conversation();
  const board = await post({
    ...other,
    target: { kind: "repository", name: "Second", repoId: "demo", sha: target.sha },
  });
  expect(board.projects).toHaveLength(2);
  expect(board.items[0].members[0].sessionId).toBe(other.sessionId);
});

it("[work.promote.race] rolls back a stale bind during worktree creation and allows recovery with the retained repository", async () => {
  const req = await conversation();
  const { store, backend, registry } = app.services;
  const create = backend.createSessionWorktree.bind(backend);
  vi.spyOn(backend, "createSessionWorktree").mockImplementationOnce(async (...args) => {
    const tree = await create(...args);
    store.appendEvent(req.sessionId, store.getOrchestratorRunId(req.sessionId), "SESSION_CHAT", {
      role: "assistant",
      content: "New choice",
    });
    return tree;
  });
  await post(req, 409);
  expect((await post({ action: "read" })).projects).toEqual([]);
  expect(store.getConversation(req.sessionId).executionMode).toBe("CHAT_ONLY");
  const sha = await backend.headSha(await registry.resolve("timer"));
  const throughSeq = store.sessionMessages(req.sessionId).messages.at(-1)!.seq;
  const board = await post({
    ...req,
    throughSeq,
    target: { ...req.target, kind: "repository", sha },
  });
  expect(board.items[0].members[0].sessionId).toBe(req.sessionId);
});

it("[work.edit] compares the original project before saving and keeps every repository with existing work", async () => {
  const { project, item } = await seed();
  const expected = { name: project.name, repoIds: project.repoIds };
  const request = {
    ...project,
    action: "updateProject",
    name: "Platform",
    expected,
    repoIds: ["demo"],
  };
  const changed = await post(request);
  expect(changed.projects).toEqual([{ id: project.id, name: "Platform", repoIds: ["demo"] }]);
  await post({ ...request, name: "from stale browser" }, 409);
  await post(item, 409);
  await post({
    ...request,
    repoIds: ["web", "demo"],
    expected: { name: "Platform", repoIds: ["demo"] },
  });
  await post(item);
  await post({ ...request, expected: { name: "Platform", repoIds: ["web", "demo"] } }, 409);
  await post(
    {
      ...request,
      repoIds: ["demo", "web", "missing"],
      expected: { name: "Platform", repoIds: ["web", "demo"] },
    },
    409,
  );
  expect((await post({ action: "read" })).items[0].members).toHaveLength(2);
});

it("[work.promote.multi] promotes only the reviewed brief and pins additional members without parallel execution", async () => {
  const { item } = await seed();
  const req = await conversation();
  const related = item.members.map((m, i) => ({
    repoId: m.repoId,
    sha: m.sha,
    referenceOnly: i === 0,
  }));
  const body = { ...req, target: { ...req.target, includeBrief: true }, companions: related };
  await post({ ...body, companions: [related[0], related[0]] }, 400);
  await post({ ...body, companions: [{ ...related[0], repoId: req.target.repoId }] }, 400);
  await post({ ...body, companions: [{ ...related[1], sha: "0".repeat(40) }] }, 409);
  expect(await app.services.registry.list()).not.toContain("timer");
  const board = await post(body);
  const row = board.items.find((r: { id: string }) => r.id === req.id);
  expect(row.members).toMatchObject([
    { repoId: "timer", sessionId: req.sessionId, referenceOnly: false },
    { ...related[0], sessionId: null, base: "head" },
    { ...related[1], sessionId: null, base: "head" },
  ]);
  expect(board.projects[0].repoIds).toEqual(["timer", "demo", "web"]);
  const navigation = await app.inject({ url: "/v1/workspace/projects/navigation" });
  expect(navigation.json()[0]).toEqual({ ...board.projects[0], sessionIds: [req.sessionId] });
  const primary = app.services.store.getSession(req.sessionId);
  const text = await readFile(path.join(primary.worktreePath, "README.md"), "utf8");
  expect(text).toContain(req.objective);
  expect(text).toContain(req.acceptance);
  expect(text).not.toMatch(/Unselected private idea|Alternative design/);
  expect(primary.workflowMode).toBe("PLAN");
  expect((await post(body)).items).toEqual(board.items);
  await post({ ...body, objective: "swapped" }, 409);
  await post({ action: "start", id: req.id, repoId: "demo", approved: true }, 409);
  await app.close();
  app = make();
  expect((await post(body)).items).toEqual(board.items);
});

it("[work.promote.membership] rejects a companion outside the chosen project and a concurrent removal", async () => {
  const { project, item } = await seed();
  const req = await conversation();
  const main = item.members[0]!,
    extra = item.members[1]!;
  const target = { kind: "project", projectId: project.id, repoId: main.repoId, sha: main.sha };
  const companion = { repoId: extra.repoId, sha: extra.sha, referenceOnly: true };
  const body = { ...req, target, companions: [companion] };
  await post({ ...body, companions: [{ ...companion, repoId: "outside" }] }, 409);
  const { backend, store } = app.services;
  const create = backend.createSessionWorktree.bind(backend);
  vi.spyOn(backend, "createSessionWorktree").mockImplementationOnce(async (...args) => {
    const tree = await create(...args);
    await post({
      ...project,
      action: "updateProject",
      expected: { name: project.name, repoIds: project.repoIds },
      repoIds: ["demo"],
    });
    return tree;
  });
  await post(body, 409);
  expect(store.getConversation(req.sessionId).executionMode).toBe("CHAT_ONLY");
  expect((await post({ action: "read" })).items).toHaveLength(0);
});
