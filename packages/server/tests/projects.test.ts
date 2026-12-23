// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WebSocket from "ws";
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
  for (const suffix of ["sync", "open", "groups", "verify", "source"]) {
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

const source = (payload: object) => post("source", payload);
it("[sources.import] creates working examples and safe folder snapshots without overwriting projects", async () => {
  const sample = { action: "demo", approved: true, name: "temperature-lab" };
  expect((await source({ ...sample, name: "../escape" })).statusCode).toBe(400);
  expect((await source({ ...sample, approved: false })).statusCode).toBe(400);
  const created = await source(sample);
  expect(created.statusCode).toBe(200);
  const { repoId, sha } = created.json();
  const dir = path.join(f.settings.repositoryRoot, repoId);
  expect(await git(dir, "rev-parse", "HEAD")).toBe(sha);
  expect(
    (await catalog()).projects.find((item: { repoId: string }) => item.repoId === repoId).setup,
  ).toEqual(expect.arrayContaining(["npm ci", "npm run build", "npm run test"]));
  expect((await execa("npm", ["run", "build"], { cwd: dir })).exitCode).toBe(0);
  expect((await execa(process.execPath, ["--test"], { cwd: dir })).exitCode).toBe(0);
  expect((await source(sample)).statusCode).toBe(409);
  const session = await post("open", { repoId, sha, base: "head" });
  expect(session.json().workflowMode).toBe("PLAN");
  expect(app.services.store.getSession(session.json().id).worktreePath).not.toBe(dir);
  const start = async () =>
    (await source({ action: "begin", name: "fresh", count: 2, bytes: 4, approved: true })).json()
      .proof;
  const batch = (proof: string, p: string) =>
    source({ action: "batch", proof, files: [{ path: p, data: "YWI=" }] });
  const proof = await start();
  for (const p of [
    "../a",
    "src/.env.test",
    ".git/config",
    "D:/a",
    "/path",
    "links\\file",
    "credentials.json",
    ".github/workflows/build.yml",
    "id_rsa",
    "a.key",
    "node_modules/pkg/test.js",
  ]) {
    expect((await batch(proof, p)).statusCode).toBe(400);
  }
  expect((await batch(proof, "src/a.ts")).statusCode).toBe(200);
  expect((await batch(proof, "src/A.ts")).statusCode).toBe(409);
  expect((await source({ action: "finish", proof })).statusCode).toBe(409);
  const fresh = await start();
  await batch(fresh, "src/a.ts");
  await batch(fresh, "tests/a.ts");
  const imported = await source({ action: "finish", proof: fresh });
  expect(imported.json().repoId).toBe("fresh");
  expect(await fs.readFile(path.join(f.settings.repositoryRoot, "fresh/src/a.ts"), "utf8")).toBe(
    "ab",
  );
  expect((await catalog()).projects.map((p: { repoId: string }) => p.repoId)).toContain("fresh");
  expect((await source({ action: "finish", proof: fresh })).statusCode).toBe(409);
  expect((await source({ action: "connect", approved: true })).statusCode).toBe(409);
});
async function connectedHost() {
  await app.close();
  app = createApp({ ...f.settings, projectGithub: true }, new FakePlanningModel());
  const service = app.services.projectSources;
  const owner = vi.spyOn(service.github, "owner").mockResolvedValue("coder");
  const list = vi
    .spyOn(service.github, "list")
    .mockResolvedValue({ repos: [{ source: "coder/one", private: true }], more: false });
  const grant = (await source({ action: "connect", approved: true })).json();
  return { owner, list, service, grant };
}
it("[sources.access] scopes GitHub read approval to the device, account and expiry via IDE RPC", async () => {
  const { owner, list, service, grant } = await connectedHost();
  const read = { action: "repos", page: 1, proof: grant.proof };
  expect((await source(read)).statusCode).toBe(409);
  expect(list).not.toHaveBeenCalled();
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const socket = new WebSocket(address.replace("http:", "ws:") + "/v1/ws");
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  const call = (method: string, params: object) =>
    new Promise<{ result?: object; error?: unknown }>((resolve) => {
      socket.once("message", (body) => resolve(JSON.parse(body.toString())));
      socket.send(JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }));
    });
  try {
    expect((await call("project.github.review", { code: grant.code })).result).toEqual({
      action: "connect",
      owner: "coder",
    });
    expect(
      (await call("project.github.decide", { code: grant.code, approved: true })).result,
    ).toEqual({ approved: true });
  } finally {
    socket.close();
  }
  expect((await source(read)).json()).toMatchObject({
    owner: "coder",
    repos: [{ source: "coder/one", private: true }],
  });
  const device = new WebAccess(app.services.store.database).issueDevice();
  expect(
    (
      await app.inject({
        method: "POST",
        url: root + "/source",
        headers: { authorization: "Bearer " + device.token },
        payload: read,
      })
    ).statusCode,
  ).toBe(409);
  const clone = vi.spyOn(service.github, "clone").mockImplementation(async (dir) => {
    await git(dir, "clone", "--no-local", f.repoPath, ".");
  });
  for (const input of [
    "../one",
    "-c",
    "x/y/z",
    "https://example.com/x/y",
    "x/y.git",
    "x/y?token=1",
  ])
    expect(
      (await source({ action: "clone", name: "x", source: input, approved: true })).statusCode,
    ).toBe(400);
  expect(clone).not.toHaveBeenCalled();
  expect(
    (
      await source({
        action: "clone",
        name: "library",
        source: "coder/one",
        approved: true,
        proof: grant.proof,
      })
    ).statusCode,
  ).toBe(200);
  expect(clone).toHaveBeenCalledWith(expect.any(String), "coder/one", true);
  owner.mockResolvedValueOnce("other");
  expect((await source(read)).statusCode).toBe(409);
  const reject = (await source({ action: "connect", approved: true })).json();
  service.review(reject.code, false);
  expect((await source({ ...read, proof: reject.proof })).statusCode).toBe(409);
  const now = Date.now();
  const time = vi.spyOn(Date, "now").mockReturnValue(now + 16 * 60000);
  try {
    expect((await source(read)).statusCode).toBe(409);
  } finally {
    time.mockRestore();
  }
});
it("[sources.publish] pins a new public or private repository to one reviewed snapshot without history", async () => {
  const { service, grant } = await connectedHost();
  service.review(grant.code, true);
  const gh = service.github;
  const create = vi.spyOn(gh, "create").mockImplementation(async (name, privateRepo) => ({
    private: privateRepo,
    destination: "coder/" + name,
    branch: "main",
  }));
  const push = vi.spyOn(gh, "push").mockImplementation(async (dir, dest, branch) => {
    const destDir = path.join(f.root, dest);
    await git(f.root, "init", "--bare", destDir);
    await git(dir, "push", destDir, "HEAD:refs/heads/" + branch);
    expect(await git(destDir, "rev-list", "--count", branch)).toBe("1");
    expect(await git(destDir, "ls-tree", "--name-only", branch)).not.toContain("dist");
    return git(destDir, "rev-parse", branch);
  });
  await fs.mkdir(path.join(f.repoPath, "dist"));
  await fs.writeFile(path.join(f.repoPath, "dist/test.js"), "skip");
  await git(f.repoPath, "add", "dist");
  await git(f.repoPath, "commit", "-m", "new history");
  const sha = await git(f.repoPath, "rev-parse", "HEAD");
  const preview = {
    action: "preview",
    repoId: "demo",
    name: "sample",
    visibility: "private",
    proof: grant.proof,
    sha,
  };
  const request = async (changes: object = {}) => (await source({ ...preview, ...changes })).json();
  const submit = (
    p: { proof: string; destination: string; visibility: string },
    changes: object = {},
  ) =>
    source({
      action: "publish",
      proof: p.proof,
      visibility: p.visibility,
      confirm: p.destination,
      approved: true,
      ...changes,
    });
  const first = await request();
  expect(first.paths).toContain("hello.txt");
  expect(first.excluded).toBe(1);
  expect((await submit(first)).statusCode).toBe(409);
  service.review(first.code, true);
  expect((await submit(first, { visibility: "public" })).statusCode).toBe(409);
  expect(create).not.toHaveBeenCalled();
  const stale = await request();
  service.review(stale.code, true);
  await git(f.repoPath, "commit", "--allow-empty", "-m", "moved");
  expect((await submit(stale)).statusCode).toBe(409);
  expect(create).not.toHaveBeenCalled();
  const current = await git(f.repoPath, "rev-parse", "HEAD");
  const bad = await request({ sha: current });
  service.review(bad.code, true);
  create.mockResolvedValueOnce({ destination: "coder/sample", private: false, branch: "main" });
  expect((await submit(bad)).statusCode).toBe(409);
  expect(push).not.toHaveBeenCalled();
  const sess = await app.services.engine.createSession("demo");
  await fs.writeFile(path.join(sess.worktreePath, "new.txt"), "snapshot");
  const cp = await app.services.backend.createCheckpoint(sess.worktreePath, sess.id, "test");
  const selected = { sessionId: sess.id, sha: cp.sha };
  expect((await source({ ...preview, ...selected })).statusCode).toBe(409);
  await app.inject({
    method: "POST",
    url: "/v1/sessions/" + sess.id + "/plan",
    payload: { objective: "test" },
  });
  await app.inject({
    method: "POST",
    url: "/v1/sessions/" + sess.id + "/approval",
    payload: { approved: true, planSeq: app.services.store.currentPlanSeq(sess.id) },
  });
  expect((await source({ ...preview, ...selected })).statusCode).toBe(409);
  app.services.store.saveCheckpoint(cp, app.services.store.getOrchestratorRunId(sess.id));
  for (const visibility of ["private", "public"]) {
    const isPrivate = visibility === "private";
    const name = "example-" + visibility;
    const ready = await request({ name, visibility, ...(isPrivate ? selected : { sha: current }) });
    if (isPrivate) expect(ready.paths).toContain("new.txt");
    expect(service.review(ready.code, true)).toMatchObject({
      visibility,
      destination: "coder/" + name,
    });
    const result = await submit(ready);
    expect(result.statusCode).toBe(200);
    expect(create).toHaveBeenLastCalledWith(name, isPrivate);
    expect((await submit(ready)).statusCode).toBe(409);
  }
  expect(push).toHaveBeenCalledTimes(2);
  expect(await git(f.repoPath, "rev-parse", "HEAD")).toBe(current);
});

it("[projects.origin] classifies the tracked host without disclosing a host URL or credentials", async () => {
  const repo = () =>
    catalog().then((data) => data.projects.find((p: { repoId: string }) => p.repoId === "demo"));
  expect((await repo()).provider).toBe("local");
  await git(f.repoPath, "remote", "add", "origin", "https://github.com/team/frontend.git");
  expect(await repo()).toMatchObject({ provider: "github", source: "team/frontend" });
  for (const [url, provider, source] of [
    ["git@gitlab.com:team/nested/backend.git", "gitlab", "team/nested/backend"],
    ["ssh://git@github.com/team/frontend.git", "github", "team/frontend"],
    ["https://gitlab.com/red/nested/frontend", "gitlab", "red/nested/frontend"],
    ["https://gitlab.com.untrusted.example/private/path", "other", undefined],
    ["https://placeholder@github.com/private/path", "other", undefined],
    ["https://github.com/private/path?token=placeholder", "other", undefined],
    ["file:///private/path", "other", undefined],
  ] as const) {
    await git(f.repoPath, "remote", "set-url", "origin", url);
    const entry = await repo();
    expect(entry.provider).toBe(provider);
    expect(entry.source).toBe(source);
    expect(JSON.stringify(entry)).not.toMatch(/placeholder|private\/path|@github|gitlab\.com/);
  }
});
