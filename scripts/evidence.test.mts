// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { archivedTrials, score } from "./rename-score.mts";
import { selectChecks } from "./staged.mts";

test("real rename pairs keep successes, recovered failures and token regressions visible", () => {
  const results = score(archivedTrials());
  assert.equal(results.baseline.completed, 6);
  assert.equal(results.candidate.completed, 6);
  assert.equal(results.baseline.toolErrors, 6);
  assert.equal(results.candidate.toolErrors, 0);
  assert.equal(results.baseline.tokens, 54057);
  assert.equal(results.candidate.tokens, 48969);
  assert.equal(results.pairs.filter((pair) => pair.deltaTokens > 0).length, 1);
});

test("compare all paired trials across the original and replication seeds", () => {
  const both = score(archivedTrials().trim() + "\n" + archivedTrials("replicate"));
  assert.equal(both.pairs.length, 12);
  assert.equal(both.pairs.filter((pair) => pair.seed >= 400).length, 6);
  assert.equal(both.baseline.completed, 12);
  assert.equal(both.candidate.completed, 11);
  assert.deepEqual(
    both.pairs.filter((p) => p.outcome === "regression").map((p) => [p.task, p.seed]),
    [["local", 401]],
  );
  const repaired = score(archivedTrials("repaired"));
  assert.equal(repaired.pairs.length, 12);
  assert.equal(repaired.baseline.completed, 12);
  assert.equal(repaired.candidate.completed, 12);
  assert.equal(repaired.candidate.toolErrors, 0);
  assert.equal(repaired.candidate.rejectedResponses, 17);
  assert.equal(repaired.baseline.rejectedResponses, 14);
  assert.equal(repaired.pairs.filter((p) => p.deltaMs < 0).length, 11);
  assert.equal(repaired.pairs.filter((p) => p.deltaTokens > 0).length, 3);
  assert.equal(
    repaired.pairs.find((p) => p.task === "local" && p.seed === 401)?.outcome,
    "both-pass",
  );
});

test("reject incomplete, duplicated and misleading trials including correct files without a final", () => {
  const lines = archivedTrials().trim().split("\n");
  assert.throws(() => score(lines.slice(1).join("\n")), /twelve/);
  assert.throws(() => score([...lines, lines[1]].join("\n")), /Duplicate/);
  const example = JSON.parse(lines[1]!);
  const replace = (change: object) =>
    score(
      lines
        .map((line, i) => (i === 1 ? JSON.stringify({ ...example, ...change }) : line))
        .join("\n"),
    );
  for (const change of [
    { final: false, failure: "requests" },
    { outside: true },
    { unsupported: 1 },
    { diagnostics: 1 },
    { denied: 1 },
  ])
    assert.throws(() => replace(change), /Incorrect verdict/);
  assert.throws(
    () => replace({ tools: ["filesystem.read_file", "lsp_refactor"] }),
    /scope mismatch/,
  );
  assert.throws(() => replace({ rejectedResponses: 1, responses: ["text"] }), /scope mismatch/);
  const failed = replace({ final: false, pass: false, failure: "requests" });
  assert.equal(failed.candidate.exact, 6);
  assert.equal(failed.candidate.completed, 5);
  assert.equal(failed.pairs[0]?.outcome, "regression");
});

test("staged router, kernel and milestone checks select the offline cases, never a live endpoint", () => {
  for (const path of [
    "packages/server/src/agents/tool-router.ts",
    "packages/kernel/src/index.ts",
    "releases/v0.12.2.md",
  ]) {
    const plan = selectChecks([path]);
    assert.ok(plan.tests.includes("packages/server/tests/failure-evidence.test.ts"));
    assert.ok(plan.tests.includes("packages/server/tests/rename-routing.test.ts"));
    assert.ok(plan.tests.every((file) => !file.includes("live-rename")));
  }
});

test("a failing hook leaves separate private evidence, rejects linked storage and still fails", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "scrapyard-hook-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-q");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "base",
  );
  writeFileSync(join(cwd, "private-file.md"), "sensitive diagnostic   \n");
  git("add", "private-file.md");
  const hook = () =>
    spawnSync(process.execPath, ["--experimental-strip-types", resolve("scripts/precommit.mts")], {
      cwd,
      encoding: "utf8",
    });
  for (let i = 0; i < 2; i++) {
    const result = hook();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Local failure evidence/);
  }
  const dir = join(cwd, "data", "failures");
  const files = readdirSync(dir);
  assert.equal(files.length, 2);
  const reports = files.map((file) => {
    const path = join(dir, file);
    if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o077, 0);
    const raw = readFileSync(path, "utf8");
    assert.doesNotMatch(raw, /private-file|sensitive diagnostic/);
    return JSON.parse(raw);
  });
  assert.equal(reports[0].stage, "staged diff");
  assert.ok(reports[0].exitCode > 0);
  assert.equal(reports[0].diagnosticFingerprint, reports[1].diagnosticFingerprint);
  assert.equal(reports[0].rerun, "npm run precommit");
  assert.equal(reports[0].indexFingerprint, reports[1].indexFingerprint);
  rmSync(dir, { recursive: true });
  symlinkSync(cwd, dir, "junction");
  const blocked = hook();
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /Unable to save local failure evidence/);
  assert.ok(!readdirSync(cwd).some((path) => path.endsWith(".json")));
});
