// SPDX-License-Identifier: Apache-2.0
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execa } from "execa";
import { expect, it, onTestFinished } from "vitest";
import { GitWorktreeBackend } from "../src/backends/git-worktree.js";
import { createApp } from "../src/http/app.js";
import { createPlan, FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

it("[git.collision] a session retry preserves the existing branch and honors an explicit base for new worktrees", async () => {
  const fx = await fixtureWorkspace();
  onTestFinished(fx.cleanup);
  const git = async (...args: string[]) => (await execa("git", args, { cwd: fx.repoPath })).stdout;
  const backend = new GitWorktreeBackend(fx.settings.worktreeRoot, 10);
  const base = await git("rev-parse", "HEAD");
  const existing = "scrapyard/session/retry";
  await git("branch", existing);
  await git("commit", "--allow-empty", "-m", "later");
  await expect(backend.createSessionWorktree(fx.repoPath, "retry")).rejects.toThrow();
  expect(await git("rev-parse", existing)).toBe(base);
  const fresh = await backend.createSessionWorktree(fx.repoPath, "new", base);
  expect(await git("-C", fresh, "branch", "--show-current")).toBe("scrapyard/session/new");
  expect(await backend.headSha(fresh)).toBe(base);
  const trial = await backend.createWorktree(fx.repoPath, "trial", base);
  expect(await git("-C", trial, "branch", "--show-current")).toBe("");
  expect(await backend.headSha(trial)).toBe(base);
});

it("[git.review] a review branch never moves an existing ref or consumes dirty changes on conflict", async () => {
  const fx = await fixtureWorkspace();
  const app = createApp(fx.settings, new FakePlanningModel(), new FakeAgentModel());
  onTestFinished(async () => {
    await app.close();
    await fx.cleanup();
  });
  const { engine, store, backend } = app.services;
  const s = await engine.createSession("demo");
  const land = (branchName: string) =>
    app.inject({
      method: "POST",
      url: "/v1/sessions/" + s.id + "/git/land",
      payload: { branchName },
    });
  expect((await land("review/test")).statusCode).toBe(409);
  await engine.submitPlan(s.id, createPlan());
  await engine.resolveApproval(s.id, true, store.currentPlanSeq(s.id));
  const main = await backend.headSha(fx.repoPath);
  await writeFile(join(s.worktreePath, "hello.txt"), "review me\n");
  const r = await land("review/test");
  expect(r.statusCode).toBe(200);
  const sha = await backend.headSha(s.worktreePath);
  expect(sha).not.toBe(main);
  expect(r.json()).toMatchObject({ commitSha: sha, filesChanged: 1, branchName: "review/test" });
  expect((await land("review/test")).json()).toMatchObject({ commitSha: sha });
  await writeFile(join(s.worktreePath, "hello.txt"), "pending change\n");
  for (const [name, code] of [
    ["review/test", 409],
    ["main", 403],
    ["bad..name", 403],
  ] as const)
    expect((await land(name)).statusCode).toBe(code);
  expect(await backend.headSha(s.worktreePath)).toBe(sha);
  expect(await backend.headSha(fx.repoPath)).toBe(main);
  expect((await execa("git", ["rev-parse", "review/test"], { cwd: fx.repoPath })).stdout).toBe(sha);
  expect((await land("review/second")).statusCode).toBe(200);
  expect((await land("review/test")).statusCode).toBe(409);
  expect((await execa("git", ["rev-parse", "review/test"], { cwd: fx.repoPath })).stdout).toBe(sha);
});
