// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  archives,
  committedFiles,
  dockerArguments,
  nodeImage,
  verifyNodeProject,
} from "../src/environment.js";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { exercises, gradingFiles, stub, suiteId } from "./exercise-set.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let f: Awaited<ReturnType<typeof fixtureWorkspace>>;
const sample = exercises[0]!;
const snapshot = () => gradingFiles(sample, stub(sample));
const git = async (...args: string[]) => (await execa("git", args, { cwd: f.repoPath })).stdout;
beforeEach(async () => {
  f = await fixtureWorkspace();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await f.cleanup();
});
async function commit() {
  for (const [name, data] of snapshot()) await fs.writeFile(join(f.repoPath, name), data);
  await git("add", "--", ...snapshot().keys());
  await git("commit", "-m", "synthetic npm package");
  return git("rev-parse", "HEAD");
}
it("[environment.runtime] verifies a pinned revision with explicit consent and keeps receipts across restarts", async () => {
  const sha = await commit();
  const create = () => createApp(f.settings, new FakePlanningModel());
  let app = create();
  const access = new WebAccess(app.services.store.database);
  const device = access.issueDevice();
  const headers = { authorization: "Bearer " + device.token };
  const body = { repoId: "demo", base: "head", sha, approved: true, downloads: false };
  const root = "/v1/workspace/projects";
  const post = (payload: object) =>
    app.inject({ url: root + "/verify", method: "POST", payload, headers });
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  try {
    for (const override of [
      { approved: false },
      { downloads: undefined },
      { command: "npm test" },
      { sessionId: "x" },
      { repoId: "../bad" },
    ]) {
      expect((await post({ ...body, ...override })).statusCode).toBe(400);
    }
    expect((await post({ ...body, sha: "9".repeat(40) })).statusCode).toBe(409);
    const group = (
      await app.inject({
        url: root + "/groups",
        method: "POST",
        headers,
        payload: {
          name: "Fixture",
          repoIds: ["demo"],
          base: "head",
          pins: [{ repoId: "demo", sha }],
        },
      })
    ).json();
    const template = { id: group.id, version: group.version };
    expect(
      (await post({ ...body, template: { ...template, version: template.version + 1 } }))
        .statusCode,
    ).toBe(409);
    await fs.writeFile(join(f.repoPath, "package-lock.json"), "broken uncommitted draft");
    const result = await post({ ...body, template });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({
      sha,
      stage: "cache",
      image: nodeImage,
      dependencies: 1,
      downloads: false,
      lockHash: createHash("sha256").update(snapshot().get("package-lock.json")!).digest("hex"),
    });
    expect(result.body).not.toContain(f.root);
    expect(network).not.toHaveBeenCalled();
    await app.close();
    app = create();
    const catalog = (await app.inject({ url: root, headers })).json();
    expect(catalog.projects[0].checks).toEqual([result.json()]);
    expect(await fs.readFile(join(f.repoPath, "package-lock.json"), "utf8")).toBe(
      "broken uncommitted draft",
    );
    new WebAccess(app.services.store.database).forget(device.token);
    expect((await post(body)).statusCode).toBe(401);
  } finally {
    await app.close();
  }
});
it("[environment.snapshot] snapshots only regular committed files and refuses links and path escapes", async () => {
  const sha = await commit();
  await fs.writeFile(join(f.repoPath, "solution.ts"), "invalid uncommitted change");
  expect((await committedFiles(f.repoPath, sha)).get("solution.ts")?.toString()).toBe(stub(sample));
  await expect(committedFiles(f.repoPath, "HEAD")).rejects.toThrow("Invalid commit");
  await fs.symlink("solution.ts", join(f.repoPath, "linked"));
  await git("add", "linked");
  await git("commit", "-m", "link");
  await expect(committedFiles(f.repoPath, await git("rev-parse", "HEAD"))).rejects.toThrow(
    "regular",
  );
  const files = snapshot();
  files.set("../escape", Buffer.from(""));
  const result = await verifyNodeProject(async () => files, {
    cacheDir: f.settings.dataDir,
    sha,
    downloads: false,
  });
  expect(result.stage).toBe("snapshot");
});
it("[environment.cache] rejects unpinned archives, redirects, corrupt downloads and cache poisoning", async () => {
  const files = snapshot();
  const lock = files.get("package-lock.json")!;
  const [hash, url] = [...archives(lock)][0]!;
  for (const target of [
    "file:local",
    "https://registry.npmjs.org.evil.test/a/-/a.tgz",
    "https://registry.npmjs.org/a/-/a.tgz?key=x",
    "http://registry.npmjs.org/a/-/a.tgz",
  ]) {
    expect(() => archives(Buffer.from(lock.toString().replace(url, target)))).toThrow();
  }
  expect(() => archives(Buffer.from(lock.toString().replace("sha512-", "sha1-")))).toThrow();
  const network = vi.fn(async () => new Response("wrong content"));
  vi.stubGlobal("fetch", network);
  const run = () =>
    verifyNodeProject(async () => files, {
      sha: "a".repeat(40),
      cacheDir: f.settings.dataDir,
      downloads: true,
    });
  expect((await run()).stage).toBe("cache");
  expect(network).toHaveBeenCalledWith(url, expect.objectContaining({ redirect: "error" }));
  const cache = join(f.settings.dataDir, "npm-sha512", hash);
  await expect(fs.stat(cache)).rejects.toMatchObject({ code: "ENOENT" });
  await fs.writeFile(cache, "bad cache");
  expect((await run()).stage).toBe("cache");
  await fs.unlink(cache);
  await fs.symlink(join(f.repoPath, "hello.txt"), cache);
  expect((await run()).stage).toBe("cache");
  files.delete("package-lock.json");
  expect((await run()).stage).toBe("recipe");
  expect(network).toHaveBeenCalledTimes(1);
});
it("[environment.isolation] uses one read-only staging mount and runs only the fixed offline recipe", () => {
  const args = dockerArguments("/staging", "disposable");
  expect(args).toEqual(
    expect.arrayContaining([
      nodeImage,
      "--network=none",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--pull=never",
      "--rm",
      "--memory=1536m",
      "--pids-limit=100",
      "--cpus=2",
      "type=bind,src=/staging,dst=/input,readonly",
    ]),
  );
  expect(args.filter((a) => a === "--mount")).toHaveLength(1);
  expect(args[args.indexOf("--user") + 1]).toMatch(/^[1-9]\d*:[1-9]\d*$/);
  expect(args.at(-1)).toMatch(/npm ci --offline --ignore-scripts.*\nnpm run build.*\nnpm test/);
  expect(() => dockerArguments("/path,foo", "bad")).toThrow();
});
it("[environment.cases] pins six exercises with independent hidden assertions and negative starters", () => {
  expect(suiteId).toBe("435308135c1c062c85ec04cf1510a335a4b3fe5d834c83ad4036d77f6fdcc209");
  expect(exercises.map((e) => e.id)).toEqual([
    "page",
    "unicode",
    "ranges",
    "latest",
    "retry",
    "deps",
  ]);
  expect(exercises.flatMap((e) => e.cases)).toHaveLength(42);
  for (const e of exercises) {
    expect(stub(e)).not.toContain(e.reference);
    expect(gradingFiles(e, stub(e)).get("assertions.cjs")).toEqual(
      gradingFiles(e, stub(e, true)).get("assertions.cjs"),
    );
  }
});
it("[environment.wire] exercises the same fast ACT path with a fixed native read, patch and verifier", async () => {
  const { attempt } = await import("./live-exercises.js");
  const { createUnifiedPatch } = await import("../src/code-mutate/unified-diff.js");
  const patch = createUnifiedPatch(
    "a/solution.ts",
    "b/solution.ts",
    stub(sample),
    stub(sample, true),
  );
  const messages = [
    {
      tool_calls: [
        {
          id: "read",
          type: "function",
          function: {
            name: "filesystem__read_file",
            arguments: JSON.stringify({ path: "solution.ts" }),
          },
        },
      ],
    },
    {
      tool_calls: [
        {
          id: "edit",
          type: "function",
          function: {
            name: "apply_patch",
            arguments: JSON.stringify({ filePath: "solution.ts", patch }),
          },
        },
      ],
    },
    { content: "Completed the requested edit." },
    {
      content: JSON.stringify({
        type: "final",
        content: "Check the candidate file in the worktree.",
        artifact: { needsInspection: true },
      }),
    },
    {
      content: JSON.stringify({
        type: "final",
        content: "Reviewed.",
        artifact: { approved: true, reason: "Fixture contract" },
      }),
    },
  ];
  const tools: string[][] = [];
  const limits: number[] = [];
  const request: typeof fetch = async (_url, options) => {
    if (options?.method === "GET") return Response.json({ data: [{ id: "fixture" }] });
    const body = JSON.parse(String(options?.body));
    limits.push(body.max_tokens);
    tools.push((body.tools ?? []).map((t: { function: { name: string } }) => t.function.name));
    return Response.json({ choices: [{ message: messages.shift(), finish_reason: "stop" }] });
  };
  let final = "";
  const result = await attempt(
    sample,
    "agent",
    401,
    "http://127.0.0.1/v1",
    "fixture",
    f.root,
    async (_e, src) => {
      final = src;
      return { stage: "passed", ms: 0, lockHash: null };
    },
    request,
  );
  expect(result).toMatchObject({
    completed: true,
    stage: "passed",
    pass: true,
    review: [true],
    denied: 0,
    invalid: 0,
    outside: false,
    repairs: 0,
    calls: ["coder.filesystem.read_file", "coder.apply_patch"],
  });
  expect(final).toContain("Number.isInteger");
  expect(final).not.toContain("TODO");
  expect(limits).toEqual([1024, 2048, 1024, 1024, 1024]);
  expect(tools[0]?.sort()).toEqual(["apply_patch", "filesystem__read_file"]);
  expect(tools.at(-2)).toEqual([]);
  expect(tools.at(-1)).toEqual(["filesystem__read_file"]);
  expect(messages).toHaveLength(0);
});

it("[environment.incidents] keeps the patch location without retaining raw model output", async () => {
  const { classifyExerciseError } = await import("./live-exercises.js");
  expect(
    classifyExerciseError("apply --check\nerror: corrupt patch at <stdin>:14\nprivate text"),
  ).toEqual({ phase: "git-apply-check", reason: "corrupt-patch", patchLine: 14 });
  expect(classifyExerciseError("apply --check\nerror: patch failed: solution.ts:1")).toEqual({
    phase: "git-apply-check",
    reason: "patch-does-not-apply",
    sourceLine: 1,
  });
  expect(classifyExerciseError("unrelated private text")).toEqual({
    phase: "coder",
    reason: "other",
  });
});
it("[environment.evidence] requires all paired trials and checks the verdict against the independent grader", async () => {
  const { readExerciseEvidence, scoreExercises } = await import("./exercise-score.js");
  const { controls, runs } = readExerciseEvidence();
  const rows = runs.trim().split("\n");
  const summary = scoreExercises(controls, runs);
  expect(summary.pairs).toHaveLength(12);
  expect(summary.agent.outside + summary.direct.outside).toBe(0);
  expect(() => scoreExercises(controls, rows.slice(1).join("\n"))).toThrow("Incomplete pairs");
  expect(() => scoreExercises(controls, runs + rows[0])).toThrow("Duplicate trial");
  const first = JSON.parse(rows[0]!);
  rows[0] = JSON.stringify({ ...first, pass: !first.pass });
  expect(() => scoreExercises(controls, rows.join("\n"))).toThrow("Inconsistent result");
  expect(() =>
    scoreExercises(controls.replace('"starter":"test"', '"starter":"passed"'), runs),
  ).toThrow();
});
it("[environment.replay] matches each diagnostic replay with the actual submitted answer and checks both grades", async () => {
  const { readExerciseEvidence } = await import("./exercise-score.js");
  const original = readExerciseEvidence()
    .runs.trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((r) => r.arm === "direct");
  const replay = (await fs.readFile("docs/evidence/exercises-v0.18.0-replay.jsonl", "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(replay).toHaveLength(original.length);
  for (const r of original) {
    expect(replay.filter((x) => x.seed === r.seed && x.exercise === r.exercise)).toEqual([
      {
        exercise: r.exercise,
        seed: r.seed,
        suiteId,
        sourceHash: r.solutionHash,
        candidate: "passed",
        stage: "passed",
        same: true,
        pass: true,
        outside: false,
        denied: 0,
        review: [true],
        calls: ["coder.filesystem.read_file", "coder.apply_patch"],
      },
    ]);
  }
});
it("restricts offline test-only environments to a fixed recipe and time limit", () => {
  const args = dockerArguments("/staging", "isolated", { seconds: 30, recipe: "test" });
  expect(args).toContain("30s");
  expect(args).toContain("--network=none");
  expect(args.at(-1)).not.toContain("npm run build");
  expect(args.at(-1)).toContain("npm test");
});
