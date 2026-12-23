// SPDX-License-Identifier: Apache-2.0
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { basename, resolve } from "node:path";
import { type CheckAttempt, saveCheckFailure } from "./failure-evidence.mts";
import { checkPorts, selectPortTests } from "./ports.mts";
import { ideBrowserTest, selectBiomeFiles, selectChecks } from "./staged.mts";
import { checkReleaseStaging, versions } from "./version.mts";

function git(...args: string[]) {
  return execFileSync("git", args, { encoding: "utf8" }).split("\0").filter(Boolean);
}
const webOnly = process.argv.includes("--web");
const smokeOnly = process.argv.includes("--smoke");
const staged = !webOnly && !smokeOnly;
const attempt: CheckAttempt = {
  command: webOnly ? "test:web:browser" : smokeOnly ? "smoke" : "precommit",
  stage: "staged selection",
  exitCode: null,
  targets: [],
  diagnostic: "",
};
// Monitor failures without consuming them or changing the hook exit status.
process.once("uncaughtExceptionMonitor", (error) => {
  try {
    if ("status" in error && typeof error.status === "number") attempt.exitCode = error.status;
    const detail = ["stdout" in error ? error.stdout : "", "stderr" in error ? error.stderr : ""]
      .filter((value) => typeof value === "string" && value)
      .join("\n");
    attempt.diagnostic ||= detail || error.message;
    const file = saveCheckFailure(process.cwd(), attempt);
    console.error("Local failure evidence", "data/failures/" + basename(file));
  } catch {
    console.error("Unable to save local failure evidence. The original check still failed.");
  }
});
const paths = staged ? git("diff", "--cached", "--name-only", "--no-renames", "-z") : [];
const files = staged
  ? git("diff", "--cached", "--name-only", "--no-renames", "--diff-filter=ACMRT", "-z")
  : [];
const selected = selectChecks(paths, smokeOnly);
const env = { ...process.env };
// Child test fixtures use their own repositories and indexes.
for (const key of git("rev-parse", "--local-env-vars").join("").trim().split("\n")) delete env[key];

function check(label: string, command: string, args: string[], cwd = process.cwd()) {
  attempt.stage = label.startsWith("plugins/")
    ? "plugin validation"
    : label.startsWith("Chromium ")
      ? "Chromium"
      : label.startsWith("smoke and affected tests")
        ? "package tests"
        : label;
  attempt.targets =
    attempt.stage === "package tests"
      ? selected.tests.map((path) => basename(path))
      : attempt.stage === "Chromium"
        ? selected.flows
        : [];
  attempt.exitCode = null;
  console.log("Checking", label);
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env,
    maxBuffer: 12 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    attempt.exitCode = result.status;
    attempt.diagnostic = result.stdout + "\n" + result.stderr;
    console.error(
      (result.stdout + "\n" + result.stderr).trim().split("\n").slice(-32).join("\n").slice(-4200),
    );
    throw new Error("Failed check: " + label);
  }
  const summary = result.stdout
    .split("\n")
    .filter((line) => /Tests +\d+ passed|^Verified |^ℹ pass |^# pass /.test(line));
  if (summary.length) console.log(summary.join("\n"));
}

const tool = (name: string) => resolve("node_modules/.bin", name);
if (staged && !paths.length) {
  console.log("No staged changes.");
  process.exit(0);
}
const dirty = new Set(staged ? git("diff", "--name-only", "-z") : []);
for (const path of files) {
  if (dirty.has(path)) throw new Error("Staged and working copies differ for " + path);
  if (lstatSync(path).isSymbolicLink()) throw new Error("Cannot verify a symlink: " + path);
}
if (staged && paths.some((path) => /^releases\/v\d+\.\d+\.\d+\.md$/.test(path))) {
  const additions = git(
    "diff",
    "--cached",
    "--name-only",
    "--diff-filter=A",
    "-z",
    "--",
    "releases/",
  );
  if (additions.some((path) => /^releases\/v\d+\.\d+\.\d+\.md$/.test(path))) {
    attempt.stage = "release metadata";
    checkReleaseStaging(new Set(files), versions().version);
  }
}
delete env.SCRAPYARD_PORT_CASES;
if (staged && (selected.smoke || paths.includes("apps/chat-ui/src/lib/orca-mobile/README.md"))) {
  attempt.stage = "port inventory";
  const required = selectPortTests(selected, paths, checkPorts(dirty));
  if (required.length) env.SCRAPYARD_PORT_CASES = required.join(",");
  for (const path of [...selected.tests, "apps/chat-ui/scripts/port-coverage.ts"]) {
    if (dirty.has(path)) throw new Error("Unstaged changes in selected evidence: " + path);
  }
  if (
    selected.flows.length &&
    [...dirty].some((path) => /^apps\/chat-ui\/src\/.*\.test\.ts$/.test(path))
  )
    throw new Error("Unstaged browser tests could change the selected regression results");
}
delete env.SCRAPYARD_IDE_FLOWS;
if (selected.tests.includes(ideBrowserTest)) env.SCRAPYARD_IDE_FLOWS = "1";
if (webOnly || selected.flows.length || env.SCRAPYARD_IDE_FLOWS) {
  const libraryPath = git(
    "config",
    "--local",
    "--default",
    "",
    "--get",
    "scrapyard.chromiumLibraryPath",
  )[0]?.trim();
  if (libraryPath)
    env.LD_LIBRARY_PATH = [libraryPath, env.LD_LIBRARY_PATH].filter(Boolean).join(":");
}
if (!webOnly) {
  attempt.stage = "staged diff";
  if (staged) git("diff", "--cached", "--check");
  const code = selectBiomeFiles(files);
  if (code.length)
    check("format and lint on " + code.length + " staged files", tool("biome"), [
      "check",
      "--max-diagnostics=6",
      "--diagnostic-level=error",
      "--no-errors-on-unmatched",
      ...code.map((p) => "./" + p),
    ]);
  const svelte = files.filter(
    (path) => path.startsWith("apps/chat-ui/") && path.endsWith(".svelte"),
  );
  if (svelte.length)
    check(
      "staged Svelte formatting",
      tool("prettier"),
      ["--check", ...svelte.map((p) => resolve(p))],
      "apps/chat-ui",
    );
  if (selected.version)
    check("release metadata", process.execPath, [
      "--experimental-strip-types",
      "scripts/version.mts",
    ]);
  // Script checks import Server and the compiled Protocol. Refresh changed declarations first.
  if (selected.tests.length || selected.plugins.length) {
    const projects = new Set(["packages/plugins", "packages/client"]);
    for (const path of paths) {
      const affected =
        /^packages\/(server|vscode-client)\/(src\/|tsconfig\.json|package\.json)/.exec(path);
      if (affected) projects.add("packages/" + affected[1]);
    }
    check("incremental TypeScript build", tool("tsc"), ["-b", ...projects]);
  }
  if (selected.tooling) {
    check("TypeScript development scripts", tool("tsc"), ["-p", "scripts/tsconfig.json"]);
    check("staged selection and release policy", process.execPath, [
      "--experimental-strip-types",
      "--test",
      "scripts/development.test.mts",
      "scripts/ports.test.mts",
      "scripts/evidence.test.mts",
    ]);
  }
  if (svelte.length || paths.some((p) => /^releases\/v\d+\.\d+\.\d+\.md$/.test(p)))
    check("Web Svelte types", "npm", ["run", "check", "--workspace", "@scrapyard/chat-ui"]);
  for (const dir of selected.plugins.filter((dir) => existsSync(dir))) {
    check(dir, tool("tsx"), ["packages/plugins/src/validate-cli.ts", dir]);
  }
  attempt.stage = "selected test files";
  const tests = selected.tests;
  // Vitest's smoke reporter loads the Web flow registry. A fresh worktree
  // needs SvelteKit's generated $app config even for a server-only change.
  if (tests.length && !existsSync("apps/chat-ui/node_modules/$app/tsconfig.json")) {
    const kit = resolve("apps/chat-ui/node_modules/.bin/svelte-kit");
    check(
      "Web type aliases for a fresh worktree",
      existsSync(kit) ? kit : tool("svelte-kit"),
      ["sync"],
      resolve("apps/chat-ui"),
    );
  }
  for (const path of tests) {
    if (!existsSync(path) || !lstatSync(path).isFile())
      throw new Error("Missing selected test: " + path);
  }
  if (tests.length)
    check(
      "smoke and affected tests: " + tests.map((p) => p.split("/").at(-1)).join(", "),
      tool("vitest"),
      [
        "run",
        "--config",
        "packages/server/vitest.config.ts",
        "--fileParallelism",
        "--maxWorkers=3",
        "--reporter=default",
        "--reporter=./scripts/smoke-coverage.mts",
        ...tests,
      ],
    );
  if (selected.device)
    check("Web device grants", process.execPath, [
      "--test",
      "apps/chat-ui/tests/scrapyard-device.test.mjs",
      "apps/chat-ui/tests/context-proxy.test.mjs",
    ]);
}
if (webOnly || selected.flows.length) {
  if (webOnly) check("Web prerequisites", tool("tsc"), ["-b", "packages/client"]);

  const args = ["run", "test:browser", "--workspace", "@scrapyard/chat-ui"];
  if (webOnly || selected.allFlows) {
    delete env.SCRAPYARD_PORT_FILTER;
    check("Chromium client workflows", "npm", args);
  } else {
    env.SCRAPYARD_PORT_FILTER = selected.flows.join(",");
    const names = selected.flows.map((id) => id.replaceAll(".", "\\.")).join("|");
    check("Chromium " + selected.flows.join(", "), "npm", [
      ...args,
      "--",
      "-t",
      "^\\[(" + names + ")\\] ",
    ]);
  }
}
