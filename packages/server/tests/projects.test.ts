// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let f: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
beforeEach(async () => {
  f = await fixtureWorkspace();
  app = createApp(f.settings, new FakePlanningModel());
});
afterEach(async () => {
  await app.close();
  await f.cleanup();
});
const root = "/v1/workspace/projects";
const catalog = async () => (await app.inject({ method: "GET", url: root })).json();
const post = (operation: string, payload: object) =>
  app.inject({ method: "POST", url: root + "/" + operation, payload });
const git = async (cwd: string, ...args: string[]) => (await execa("git", args, { cwd })).stdout;
it("[projects.catalog] checks local setup without running scripts or leaking paths", async () => {
  await fs.writeFile(path.join(f.repoPath, "package-lock.json"), "{}");
  await fs.writeFile(
    path.join(f.repoPath, "package.json"),
    JSON.stringify({ scripts: { build: "private command" } }),
  );
  await git(f.repoPath, "add", "package-lock.json", "package.json");
  await git(f.repoPath, "commit", "-m", "setup");
  await fs.writeFile(path.join(f.repoPath, "note.txt"), "private draft");
  const data = await catalog();
  expect(data.environment).toMatchObject({ node: process.versions.node, root: true, data: true });
  expect(data.projects).toMatchObject([
    {
      repoId: "demo",
      branch: "main",
      dirty: true,
      upstream: null,
      setup: ["npm ci", "npm run build"],
    },
  ]);
  expect(JSON.stringify(data)).not.toContain(f.root);
  expect(JSON.stringify(data)).not.toContain("private");
});
it("[projects.groups] stores versioned selections across restarts and refuses stale writes and paths", async () => {
  const input = { name: "Release", repoIds: ["demo"], base: "head" };
  const saved = await post("groups", input);
  expect(saved.statusCode).toBe(200);
  const group = saved.json();
  await app.close();
  app = createApp(f.settings, new FakePlanningModel());
  expect((await catalog()).groups).toEqual([group]);
  expect((await post("groups", { ...group, name: "API" })).statusCode).toBe(200);
  expect((await post("groups", group)).statusCode).toBe(409);
  expect((await post("groups", { ...input, repoIds: ["demo", "demo"] })).statusCode).toBe(400);
  expect((await post("groups", { ...input, repoIds: ["../elsewhere"] })).statusCode).toBe(400);
  const changed = (await catalog()).groups[0];
  expect(
    (await post("groups", { id: changed.id, version: changed.version, remove: true })).statusCode,
  ).toBe(200);
  expect((await catalog()).groups).toEqual([]);
  expect(await git(f.repoPath, "branch", "--show-current")).toBe("main");
});
it("[projects.sync] fetches only selected tracking branches and opens pinned isolated conversations", async () => {
  const clone = path.join(f.settings.repositoryRoot, "client");
  await git(f.root, "clone", f.repoPath, clone);
  const before = await git(clone, "rev-parse", "HEAD");
  await fs.writeFile(path.join(clone, "hello.txt"), "local work");
  await fs.writeFile(path.join(f.repoPath, "hello.txt"), "upstream");
  await git(f.repoPath, "commit", "-am", "advance");
  const head = await git(f.repoPath, "rev-parse", "HEAD");
  const selected = { repoId: "client", branch: "main", upstream: "origin/main" };
  expect((await post("sync", { projects: [selected] })).statusCode).toBe(400);
  expect(
    (await post("sync", { approved: true, projects: [{ ...selected, remote: "other" }] }))
      .statusCode,
  ).toBe(400);
  expect(
    (await post("sync", { approved: true, projects: [{ ...selected, repoId: "../client" }] }))
      .statusCode,
  ).toBe(400);
  expect(await git(clone, "rev-parse", "origin/main")).toBe(before);
  const synced = await post("sync", {
    approved: true,
    projects: [selected, { ...selected, repoId: "demo" }],
  });
  expect(synced.json()).toMatchObject([
    { repoId: "client", ok: true },
    { repoId: "demo", ok: false },
  ]);
  expect((await catalog()).projects[0]).toMatchObject({
    head: before,
    remoteHead: head,
    behind: 1,
    ahead: 0,
    dirty: true,
  });
  const session = await app.services.engine.createSession();
  const open = { repoId: "client", base: "upstream", sha: head, sessionId: session.id };
  expect((await post("open", { ...open, sha: before })).statusCode).toBe(409);
  expect((await post("open", open)).json()).toMatchObject({
    id: session.id,
    repoId: "client",
    workflowMode: "PLAN",
  });
  const tree = app.services.engine.getSession(session.id).worktreePath;
  expect(await fs.readFile(path.join(tree, "hello.txt"), "utf8")).toBe("upstream");
  expect(await git(clone, "rev-parse", "HEAD")).toBe(before);
  expect(await fs.readFile(path.join(clone, "hello.txt"), "utf8")).toBe("local work");
  expect((await post("open", { ...open, repoId: "demo", base: "head" })).statusCode).toBe(409);
  const other = await post("open", { repoId: "demo", base: "head", sha: head });
  expect(other.json().id).not.toBe(session.id);
  expect(other.json().repoId).toBe("demo");
});

it("[projects.access] enforces device grants, registered IDs and pinned commits", async () => {
  const access = new WebAccess(app.services.store.database);
  const device = access.issueDevice();
  const headers = { authorization: "Bearer " + device.token };
  const read = () => app.inject({ url: root, headers });
  expect((await read()).statusCode).toBe(200);
  expect((await app.inject({ url: root + "/groups", headers })).statusCode).toBe(401);
  for (const suffix of ["sync", "open", "groups", "verify"]) {
    expect(
      (await app.inject({ method: "POST", url: root + "/" + suffix, headers, payload: {} }))
        .statusCode,
    ).toBe(400);
  }
  expect(
    (await app.inject({ method: "POST", url: root + "/push", headers, payload: {} })).statusCode,
  ).toBe(401);
  access.forget(device.token);
  expect((await read()).statusCode).toBe(401);
  const sha = await git(f.repoPath, "rev-parse", "HEAD");
  const request = { base: "head", repoId: "demo", sha };
  await fs.symlink(f.repoPath, path.join(f.settings.repositoryRoot, "alias"), "dir");
  for (const repoId of [
    "alias",
    "demo/.git",
    "demo/../demo",
    "demo/unregistered",
    "/demo",
    "demo\\sub",
  ]) {
    expect((await post("open", { ...request, repoId })).statusCode).toBe(400);
  }
  expect((await post("open", { ...request, sha: "main" })).statusCode).toBe(400);
  expect((await post("open", { ...request, base: "upstream" })).statusCode).toBe(409);
  expect((await post("open", { ...request, command: "npm start" })).statusCode).toBe(400);
  expect(app.services.store.listConversations()).toEqual([]);
});
it("ignores symlinked manifests, separates setup by revision and never fetches unrelated branches", async () => {
  const clone = path.join(f.settings.repositoryRoot, "consumer");
  await git(f.root, "clone", f.repoPath, clone);
  await fs.writeFile(path.join(f.repoPath, "package.json"), '{"scripts":{"test":"private"}}');
  await fs.writeFile(path.join(f.repoPath, "pnpm-lock.yaml"), "");
  await fs.symlink("package.json", path.join(f.repoPath, "scrapyard.manifest.yaml"));
  await git(f.repoPath, "add", "package.json", "pnpm-lock.yaml", "scrapyard.manifest.yaml");
  await git(f.repoPath, "commit", "-m", "new dependencies");
  await git(f.repoPath, "branch", "other");
  const input = { repoId: "consumer", branch: "main", upstream: "origin/main" };
  expect(
    (await post("sync", { projects: [{ ...input, branch: "stale" }], approved: true })).json()[0]
      .ok,
  ).toBe(false);
  expect((await post("sync", { projects: [input], approved: true })).json()[0].ok).toBe(true);
  const state = (await catalog()).projects[0];
  expect(state).toMatchObject({
    repoId: "consumer",
    remoteSetup: ["pnpm install --frozen-lockfile", "pnpm run test"],
    setup: [],
    remoteManifest: false,
  });
  expect(await git(clone, "branch", "--remotes", "--list", "origin/other")).toBe("");
});
it("keeps onboarding available with empty repositories or a missing root", async () => {
  const repo = path.join(f.settings.repositoryRoot, "empty");
  await git(f.root, "init", "-b", "main", repo);
  const data = await catalog();
  expect(data.projects[1].error).toContain("commit");
  await app.close();
  app = createApp(
    { ...f.settings, repositoryRoot: path.join(f.root, "absent") },
    new FakePlanningModel(),
  );
  expect(await catalog()).toMatchObject({ projects: [], environment: { root: false } });
});

it("retains failed sync evidence and blocks stale upstream worktrees until a successful retry", async () => {
  const clone = path.join(f.settings.repositoryRoot, "frontend");
  await git(f.root, "clone", f.repoPath, clone);
  const remoteHead = await git(clone, "rev-parse", "origin/main");
  const sync = {
    approved: true,
    projects: [{ repoId: "frontend", branch: "main", upstream: "origin/main" }],
  };
  const open = { repoId: "frontend", base: "upstream", sha: remoteHead };
  await git(clone, "remote", "set-url", "origin", path.join(f.root, "missing"));
  const failed = await post("sync", sync);
  expect(failed.json()[0].ok).toBe(false);
  expect(failed.body).not.toContain(f.root);
  await app.close();
  app = createApp(f.settings, new FakePlanningModel());
  expect((await catalog()).projects[1].lastSync).toMatchObject({ ok: false });
  expect((await post("open", open)).statusCode).toBe(409);
  await git(clone, "remote", "set-url", "origin", f.repoPath);
  expect((await post("sync", sync)).json()[0].ok).toBe(true);
  expect((await catalog()).projects[1].lastSync).toMatchObject({ ok: true });
  expect((await post("open", open)).statusCode).toBe(200);
  expect(
    app.services.store.database
      .prepare("SELECT ok FROM project_sync_log WHERE repo_id=? ORDER BY seq")
      .all("frontend")
      .map((row) => row.ok),
  ).toEqual([0, 1]);
});

it("[environment.pins] validates the whole group, persists locked revisions and rejects outdated templates before creating worktrees", async () => {
  const repoId = "demo",
    sha = await git(f.repoPath, "rev-parse", "HEAD");
  const body = { name: "Pinned", base: "head", repoIds: [repoId], pins: [{ repoId, sha }] };
  expect((await post("groups", { ...body, pins: [] })).statusCode).toBe(400);
  expect((await post("groups", { ...body, pins: [{ repoId: "other", sha }] })).statusCode).toBe(
    400,
  );
  expect(
    (await post("groups", { ...body, pins: [{ repoId, sha: "0".repeat(40) }] })).statusCode,
  ).toBe(409);
  const saved = (await post("groups", body)).json();
  expect(saved).toMatchObject(body);
  await app.close();
  app = createApp(f.settings, new FakePlanningModel());
  expect((await catalog()).groups).toEqual([saved]);
  const target = { repoId, sha, base: "head", template: { id: saved.id, version: saved.version } };
  expect((await post("open", target)).statusCode).toBe(200);
  const update = (await post("groups", { ...saved, name: "Revised" })).json();
  expect((await post("open", target)).statusCode).toBe(409);
  const dispatch = async (template: object) =>
    app.inject({
      url: "/v1/workspace/tasks",
      method: "POST",
      payload: { ...target, template, requestId: randomUUID(), objective: "Plan verification" },
    });
  expect((await dispatch(target.template)).statusCode).toBe(409);
  const latest = { id: update.id, version: update.version };
  expect((await dispatch(latest)).statusCode).toBe(202);
  await git(f.repoPath, "commit", "--allow-empty", "-m", "advance");
  const next = await git(f.repoPath, "rev-parse", "HEAD");
  expect((await post("open", { ...target, template: latest, sha: next })).statusCode).toBe(409);
  expect((await dispatch(latest)).statusCode).toBe(409);
  expect(app.services.engine.listSessions()).toHaveLength(2);
});
