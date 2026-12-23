// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { gitlabProjectSchema } from "@scrapyard/protocol";
import { execa } from "execa";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadSettings } from "../src/config.js";
import { createApp } from "../src/http/app.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

type Options = { cwd: string; extendEnv?: boolean; env: NodeJS.ProcessEnv; input?: string };
const mock = vi.hoisted(() => ({
  cli: vi.fn<(args: string[], options: Options) => unknown>(),
  remote: vi.fn<(args: string[], options: Options) => Promise<string>>(),
  installation: vi.fn(),
}));
// Stop all provider commands at the child process boundary, including any
// mistaken GitHub call. Only disposable local Git fixtures can actually run.
vi.mock("execa", async (importOriginal) => {
  const original = await importOriginal<typeof import("execa")>();
  return {
    ...original,
    execa: (file: string, args: string[], opts: Options) => {
      if (file === "gh") throw Error("Unexpected GitHub request");
      if (file === "glab") return Promise.resolve({ stdout: JSON.stringify(mock.cli(args, opts)) });
      if (file === "git" && args[0] === "--exec-path")
        mock.installation(Boolean(opts.env?.HOME && opts.env.HOME !== "/"));
      if (args.some((arg) => arg.startsWith("https://") || arg.startsWith("http://"))) {
        if (!file.endsWith("/git")) throw Error("Expected a resolved Git installation");
        return mock.remote(args, opts).then((stdout) => ({ stdout }));
      }
      return original.execa(file, args, opts);
    },
  };
});

let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
const api = (payload: object) =>
  app.inject({ method: "POST", url: "/v1/workspace/projects/source", payload });
const git = async (cwd: string, ...args: string[]) => (await execa("git", args, { cwd })).stdout;
const connect = { action: "connect", provider: "gitlab", approved: true };
const source = "dev-team/front_end/design.system";
const clone = { action: "clone", provider: "gitlab", source, name: "lab-project", approved: true };
beforeEach(async () => {
  fixture = await fixtureWorkspace();
  app = createApp(
    { ...fixture.settings, projectGithub: true, projectGitlab: true },
    new FakePlanningModel(),
  );
  mock.cli.mockReset().mockImplementation((args, options) => {
    expect(args.slice(0, 3)).toEqual(["api", "--hostname", "gitlab.com"]);
    expect(args[4]).toBe("--jq");
    expect(options.extendEnv).toBe(false);
    expect(options.env).toMatchObject({
      GITLAB_HOST: "gitlab.com",
      GITLAB_API_HOST: "gitlab.com",
      GLAB_API_PROTOCOL: "https",
      GLAB_SKIP_TLS_VERIFY: "false",
      GLAB_USE_KEYRING: "true",
      GLAB_SEND_TELEMETRY: "false",
      GLAB_CHECK_UPDATE: "false",
    });
    expect(options.env).not.toHaveProperty("GITLAB_TOKEN");
    expect(options.env).not.toHaveProperty("HTTPS_PROXY");
    if (args[3] === "user") return { owner: "demo.user" };
    if (
      args[3] === "projects?membership=true&order_by=last_activity_at&sort=desc&per_page=30&page=2"
    )
      return [
        { source, visibility: "private" },
        { source: "team/hidden", visibility: "internal" },
        { source: "example.org/../escape", visibility: "public" },
        ...Array.from({ length: 27 }, (_, i) => ({
          source: "team/item-" + i,
          visibility: "public",
        })),
      ];
    if (args[3] === "projects") {
      expect(args.slice(-4)).toEqual(["--method", "POST", "--input", "-"]);
      const body = JSON.parse(options.input!);
      expect(body).toEqual({
        name: body.name,
        path: body.name,
        visibility: body.visibility,
        initialize_with_readme: false,
      });
      return {
        destination: "demo.user/" + body.name,
        visibility: body.visibility,
        branch: null,
        empty: true,
      };
    }
    throw Error("Unexpected CLI endpoint");
  });
  mock.installation.mockClear();
  mock.remote.mockReset().mockRejectedValue(new Error("Unexpected network operation"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await app.close();
  await fixture.cleanup();
});
async function authorized() {
  const grant = (await api(connect)).json();
  app.services.projectSources.review(grant.code, true, "gitlab");
  return grant.proof as string;
}

it("[sources.gitlab.access] binds private reads to the exact provider, host account, device and unexpired review", async () => {
  vi.stubEnv("GITLAB_TOKEN", "fixture-untrusted");
  vi.stubEnv("HTTPS_PROXY", "fixture-untrusted");
  const host = app.services.projectSources;
  const grant = (await api(connect)).json();
  expect(grant).toMatchObject({ provider: "gitlab", proof: expect.any(String) });
  const read = { action: "repos", provider: "gitlab", page: 2, proof: grant.proof };
  expect((await api(read)).statusCode).toBe(409);
  expect(() => host.review(grant.code, true)).toThrow();
  expect(host.review(grant.code, true, "gitlab")).toEqual({
    action: "connect",
    owner: "demo.user",
    provider: "gitlab",
  });
  const gh = vi.spyOn(host.github, "owner").mockResolvedValue("coder");
  for (const provider of ["github", undefined]) {
    expect((await api({ ...read, provider })).statusCode).toBe(409);
    expect(
      (await api({ ...clone, source: "team/one", proof: grant.proof, provider })).statusCode,
    ).toBe(409);
  }
  expect(gh).not.toHaveBeenCalled();
  const github = (await api({ action: "connect", approved: true })).json();
  host.review(github.code, true);
  expect((await api({ ...read, proof: github.proof })).statusCode).toBe(409);
  await expect(
    host.run({ action: "repos", provider: "gitlab", page: 2, proof: grant.proof }, "wrong-device"),
  ).rejects.toThrow();
  const listed = (await api(read)).json();
  expect(listed).toMatchObject({ owner: "demo.user", provider: "gitlab", more: true });
  expect(listed.repos).toHaveLength(29);
  expect(listed.repos.slice(0, 3)).toEqual([
    { source, private: true },
    { source: "team/hidden", private: true },
    { source: "team/item-0", private: false },
  ]);
  mock.cli.mockReturnValueOnce({ owner: "other" });
  expect((await api(read)).statusCode).toBe(409);
  const cancel = { action: "cancel", proof: grant.proof };
  expect((await api(cancel)).statusCode).toBe(409);
  expect((await api(read)).statusCode).toBe(200);
  await api({ ...cancel, provider: "gitlab" });
  expect((await api(read)).statusCode).toBe(409);
  const proof = await authorized();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60000);
  try {
    expect((await api({ ...read, proof })).statusCode).toBe(409);
  } finally {
    clock.mockRestore();
  }
  mock.cli.mockImplementationOnce(() => {
    throw Error("fixture-untrusted");
  });
  const error = await api(connect);
  expect(error.statusCode).toBe(409);
  expect(error.body).not.toContain("fixture-untrusted");
  expect(mock.remote).not.toHaveBeenCalled();
});

it("[sources.gitlab.clone] accepts nested HTTPS slugs without ambient credentials or fallback", async () => {
  expect(loadSettings({ SCRAPYARD_PROJECT_GITHUB: "1" }).projectGitlab).toBe(false);
  expect(loadSettings({ SCRAPYARD_PROJECT_GITLAB: "1" })).toMatchObject({
    projectGithub: false,
    projectGitlab: true,
  });
  expect(gitlabProjectSchema.safeParse(source).success).toBe(true);
  for (const input of [
    "gitlab.com",
    "https://gitlab.com/a/b",
    "x:y/z",
    "team/project.git",
    "a/b.atom",
    "group/../name",
    "foo/.hidden/x",
    "x//y",
    "foo/bar?token=x",
    "user:pass@host/secret",
    "a%2Fb/c",
    "a/b#r",
    "a/b/-/blob",
    "a/b\\c",
    "team/repo\n",
    "team/glpat-" + "a".repeat(24),
  ]) {
    expect((await api({ ...clone, source: input })).statusCode).toBe(400);
  }
  expect((await api({ ...clone, provider: "other" })).statusCode).toBe(400);
  expect((await api({ ...clone, provider: undefined })).statusCode).toBe(400);
  expect((await api({ ...clone, proof: randomUUID() })).statusCode).toBe(409);
  expect(mock.remote).not.toHaveBeenCalled();
  mock.remote.mockImplementation(async (args, opts) => {
    expect(args).toContain("https://gitlab.com/" + source + ".git");
    expect(args).toContain("http.followRedirects=false");
    expect(args).toContain("credential.helper=");
    expect(opts.extendEnv).toBe(false);
    expect(opts.env).toMatchObject({
      GIT_ALLOW_PROTOCOL: "https",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      HOME: "/",
    });
    const actual = await execa(path.join(opts.env.GIT_EXEC_PATH!, "git"), ["--version"], opts);
    expect(actual.stdout).toBe(await git(opts.cwd, "--version"));
    await git(opts.cwd, "clone", "--no-local", "--no-checkout", fixture.repoPath, ".");
    return "";
  });
  const proof = await authorized();
  const result = await api({ ...clone, proof });
  expect(result.statusCode).toBe(200);
  expect(mock.remote.mock.calls[0]?.[0]).toContain(
    "credential.https://gitlab.com.helper=!glab auth git-credential",
  );
  expect(mock.remote.mock.calls[0]?.[1].env.GLAB_USE_KEYRING).toBe("true");
  expect(mock.remote.mock.calls[0]?.[1].env.GLAB_CONFIG_DIR).toBe(
    mock.cli.mock.calls[0]?.[1].env.GLAB_CONFIG_DIR,
  );
  mock.remote.mockRejectedValueOnce(new Error("fixture-private"));
  const denied = await api({ ...clone, proof, name: "inaccessible" });
  expect(denied.statusCode).toBe(400);
  expect(denied.body).not.toContain("fixture-private");
  expect(mock.remote).toHaveBeenCalledTimes(2);
  await app.close();
  app = createApp({ ...fixture.settings, projectGithub: true }, new FakePlanningModel());
  const before = mock.cli.mock.calls.length;
  expect((await api(connect)).statusCode).toBe(409);
  expect((await api({ ...clone, proof, name: "denied" })).statusCode).toBe(409);
  expect((await api({ ...clone, name: "anonymous" })).statusCode).toBe(200);
  expect(mock.remote.mock.calls.at(-1)?.[0].join(" ")).not.toContain("auth git-credential");
  expect(mock.cli).toHaveBeenCalledTimes(before);
  expect(mock.installation).toHaveBeenCalledWith(true);
});

it("[sources.gitlab.publish] confines new public and private projects to an approved, one-shot, history-free snapshot", async () => {
  const proof = await authorized(),
    sha = await git(fixture.repoPath, "rev-parse", "HEAD");
  const preview = {
    action: "preview",
    provider: "gitlab",
    proof,
    repoId: "demo",
    name: "lab",
    sha,
    visibility: "private",
  };
  const submit = (ticket: { proof: string; destination: string; visibility: string }) => ({
    action: "publish",
    proof: ticket.proof,
    provider: "gitlab",
    approved: true,
    visibility: ticket.visibility,
    confirm: ticket.destination,
  });
  const host = app.services.projectSources;
  const ticket = (await api(preview)).json();
  expect(ticket).toMatchObject({
    destination: "demo.user/lab",
    provider: "gitlab",
    paths: ["hello.txt"],
  });
  expect((await api(submit(ticket))).statusCode).toBe(409);
  expect(() => host.review(ticket.code, true, "github")).toThrow();
  expect(host.review(ticket.code, true, "gitlab")).toMatchObject({
    provider: "gitlab",
    action: "publish",
    visibility: "private",
    sha,
  });
  expect(
    (await api({ ...submit(ticket), provider: "github", confirm: "demo/lab" })).statusCode,
  ).toBe(409);
  expect((await api({ ...submit(ticket), visibility: "public" })).statusCode).toBe(409);
  expect(mock.remote).not.toHaveBeenCalled();
  const fakeCli = mock.cli.getMockImplementation()!;
  mock.cli.mockImplementation((args, opts) =>
    args[3] === "projects"
      ? { destination: "other/lab", branch: "main", visibility: "public", empty: true }
      : fakeCli(args, opts),
  );
  const mismatch = (await api(preview)).json();
  host.review(mismatch.code, true, "gitlab");
  expect((await api(submit(mismatch))).statusCode).toBe(409);
  expect(mock.remote).not.toHaveBeenCalled();
  mock.cli.mockImplementation(fakeCli);
  for (const visibility of ["private", "public"]) {
    const name = "lab-" + visibility;
    const ready = (await api({ ...preview, name, visibility })).json();
    host.review(ready.code, true, "gitlab");
    const dest = path.join(fixture.root, name);
    await git(fixture.root, "init", "--bare", dest);
    mock.remote.mockImplementation(async (args, opts) => {
      expect(args).toContain("credential.https://gitlab.com.helper=!glab auth git-credential");
      expect(args).toContain("https://gitlab.com/demo.user/" + name + ".git");
      if (args.includes("push")) {
        expect(args.at(-1)).toBe("HEAD:refs/heads/main");
        return git(opts.cwd, "push", dest, args.at(-1)!);
      }
      return git(opts.cwd, "ls-remote", "--refs", dest, "refs/heads/main");
    });
    const responses = await Promise.all([api(submit(ready)), api(submit(ready))]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(responses.find((r) => r.statusCode === 200)!.json()).toMatchObject({
      provider: "gitlab",
      url: "https://gitlab.com/demo.user/" + name,
      visibility,
      sha: await git(dest, "rev-parse", "main"),
    });
    expect(await git(dest, "rev-list", "--count", "main")).toBe("1");
  }
  expect(mock.remote).toHaveBeenCalledTimes(4);
});

it("[sources.secrets] preserves approved scaffold contents and refuses token-bearing GitLab snapshots", async () => {
  const host = app.services.projectSources;
  const readme = "# Shared plan\n\nAgree on scope first.\n";
  await host.scaffold("draft", readme);
  expect(
    await fs.readFile(path.join(fixture.settings.repositoryRoot, "draft", "README.md"), "utf8"),
  ).toBe(readme);
  for (const prefix of ["glpat-", "glrt-", "glptt-", "glcbt-", "gldt-", "_gitlab_session="]) {
    await expect(host.scaffold("blocked", prefix + "X".repeat(24))).rejects.toThrow("金鑰");
  }
  expect(await fs.readdir(fixture.settings.repositoryRoot)).not.toContain("blocked");
});
