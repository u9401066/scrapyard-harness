import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { clientFlows } from "../apps/chat-ui/scripts/port-coverage.ts";
import { verifyInstalled, verifyPackage } from "./release-verify.mts";
import { selectBiomeFiles, selectChecks, smokeTests } from "./staged.mts";
import {
  checkReleaseStaging,
  checkVsixReadme,
  nextVersion,
  releaseDocs,
  releaseLine,
  syncReleaseDoc,
  versions,
} from "./version.mts";

test("precommit sends YAML ledgers and workflows to Biome alongside code", () => {
  const inputs = ["references/upstreams.yaml", ".github/workflows/ci.yml", "scripts/precommit.mts"];
  assert.deepEqual(selectBiomeFiles([...inputs, "package-lock.json", "App.svelte"]), inputs);
});

test("documentation does not start a suite and a reviewer change selects its own flows", () => {
  const docs = selectChecks(["README.md", "apps/chat-ui/src/lib/orca-mobile/README.md"]);
  assert.deepEqual(docs.tests, []);
  assert.deepEqual(docs.flows, []);
  const review = selectChecks(["apps/chat-ui/src/lib/components/ScrapyardReview.svelte"]);
  assert.deepEqual(review.flows, ["review.ranges", "review.batch", "review.limit"]);
  assert.deepEqual(review.tests, smokeTests);
  assert.equal(review.device, true);
});

test("staged server and plugin files select deduplicated, bounded checks", () => {
  const plan = selectChecks([
    "packages/server/src/http/mcp-server.ts",
    "packages/server/src/mcp/hub.ts",
    "plugins/scrapyard-core/plugin.json",
  ]);
  assert.deepEqual(plan.tests, [
    ...smokeTests,
    "packages/server/tests/local-boundary.test.ts",
    "packages/server/tests/plugin-capabilities.test.ts",
    "packages/server/tests/mcp-hub.test.ts",
    "packages/server/tests/integrations.test.ts",
    "packages/plugins/tests/agent-plugin.test.ts",
  ]);
  assert.deepEqual(plan.plugins, ["plugins/scrapyard-core"]);
  assert.deepEqual(plan.flows, []);
});

test("plugin declarations, role routing, registration and dispatch select capability evidence", () => {
  for (const path of [
    "plugins/scrapyard-goal-mode/io.scrapyard.harness/agents/security-verifier.md",
    "plugins/scrapyard-core/io.scrapyard.harness/extension.json",
    "packages/plugins/src/index.ts",
    "packages/server/src/services.ts",
    "packages/server/src/agents/tool-router.ts",
    "packages/server/src/goals/service.ts",
    "releases/v0.17.0.md",
  ])
    assert.ok(
      selectChecks([path]).tests.includes("packages/server/tests/plugin-capabilities.test.ts"),
      path,
    );
});

test("standalone smoke runs without staged files and code changes cannot drop the baseline", () => {
  assert.deepEqual(selectChecks([], true).tests, smokeTests);
  assert.deepEqual(selectChecks([]).tests, []);
  for (const path of [
    "package-lock.json",
    "scripts/staged.mts",
    "packages/server/src/new.ts",
    "apps/chat-ui/server.js",
  ]) {
    const plan = selectChecks([path]);
    assert.equal(plan.device, true);
    assert.ok(smokeTests.every((test) => plan.tests.includes(test)));
  }
});

test("workspace settings select the browser, permission and dispatch regressions", () => {
  const shared = selectChecks(["packages/client/src/presentation.ts"]);
  for (const id of [
    "recipes.web",
    "recipes.stale",
    "recipes.conditions",
    "assembly.graph",
    "chat.code",
    "chat.live",
  ])
    assert.ok(shared.flows.includes(id));
  assert.ok(shared.tests.includes("packages/server/tests/integrations.test.ts"));
  assert.ok(shared.tests.includes("packages/vscode-client/tests/conversation.test.ts"));
  const web = selectChecks(["apps/chat-ui/src/lib/components/ScrapyardSettings.svelte"]);
  for (const id of [
    "recipes.web",
    "recipes.stale",
    "assembly.graph",
    "assembly.compare",
    "lab.compare",
    "settings.plugins",
    "settings.roles",
    "settings.integrations",
    "settings.appearance",
  ])
    assert.ok(web.flows.includes(id));
  for (const path of [
    "packages/server/src/plugins/integration-access.ts",
    "packages/server/src/goals/service.ts",
    "packages/server/src/http/integrations.ts",
    "packages/server/src/skills/runtime.ts",
  ])
    assert.ok(selectChecks([path]).tests.includes("packages/server/tests/integrations.test.ts"));
  const composer = selectChecks(["apps/chat-ui/src/lib/components/chat/ChatWindow.svelte"]);
  assert.ok(composer.flows.includes("side.composer") && composer.flows.includes("side.web"));
});

test("side chat selects the browser host and storage regressions independently", () => {
  const webview = "packages/vscode-client/tests/side-webview.test.ts";
  const rpc = "packages/server/tests/side-chat.test.ts";
  const ide = selectChecks(["packages/vscode-client/src/chat-webview.ts"]);
  assert.ok(ide.tests.includes(webview));
  assert.deepEqual(ide.flows, []);
  assert.ok(selectChecks(["packages/server/src/http/side-chat.ts"]).tests.includes(rpc));
  const release = selectChecks(["releases/v0.12.0.md"]);
  assert.ok(release.tests.includes(webview) && release.tests.includes(rpc));
});

test("milestones check all protected clients and ordinary code changes use the affected flows", () => {
  const plan = selectChecks(["releases/v1.2.3.md"]);
  assert.deepEqual(plan.flows, clientFlows);
  assert.equal(plan.allFlows, true);
  assert.ok(plan.tests.includes("packages/server/tests/workspace-review.test.ts"));
  assert.ok(plan.tooling && plan.device && plan.version);
  const drafts = selectChecks(["apps/chat-ui/src/lib/stores/composerDrafts.ts"]);
  assert.ok(drafts.flows.includes("chat.delivery"));
  assert.equal(drafts.allFlows, false);
  const runner = selectChecks(["packages/server/src/persistence/continuous-runner.ts"]);
  assert.ok(runner.tests.includes("packages/server/tests/continuous-runner.test.ts"));
});

test("only an explicit dispatch runs the read-only CI workflow", () => {
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  assert.match(ci, /^on:\n {2}workflow_dispatch:\n\npermissions:\n {2}contents: read\n/m);
  assert.doesNotMatch(ci, /(?:^\s+(?:push|schedule|release|pull_request):|gh release |git push )/m);
});

test("message codec changes exercise handoffs, cache prefixes and context projection", () => {
  for (const path of [
    "plugins/scrapyard-toon/io.scrapyard.harness/extension.json",
    "packages/server/src/model/openai-agent.ts",
    "packages/server/src/plugins/agent-messages.ts",
  ]) {
    const { tests } = selectChecks([path]);
    for (const suite of ["agent-messages", "v05-adaptive-harness", "v06-autonomous-24x7"])
      assert.ok(tests.includes("packages/server/tests/" + suite + ".test.ts"));
  }
});

test("a release advances every bundled client, lockfile and handoff without bumping plugins", () => {
  const { version } = versions();
  const next = nextVersion(version, "patch");
  const { changed: updated, release } = versions(next);
  for (const path of releaseDocs) {
    assert.ok(selectChecks([path]).version, path);
    assert.ok(updated.get(path)?.includes(releaseLine(release)), path);
  }
  assert.ok(updated.has("scrapyard.manifest.yaml"));
  assert.ok(updated.has("manifests/scrapyard.manifest.yaml"));
  const metadata = (path: string) => {
    const body = updated.get(path);
    assert.ok(body, path);
    return JSON.parse(body);
  };
  const staged = new Set([...updated.keys(), "releases/v" + next + ".md"]);
  checkReleaseStaging(staged, next);
  for (const missing of [
    "packages/client/package.json",
    "packages/vscode-client/package.json",
    "memory-bank/activeContext.md",
  ]) {
    const partial = new Set(staged);
    partial.delete(missing);
    assert.throws(() => checkReleaseStaging(partial, next), /Missing staged release file/);
  }
  const lock = metadata("package-lock.json");
  assert.equal(lock.packages[""].version, next);
  for (const name of ["apps/chat-ui", "packages/vscode-client"]) {
    const entry = metadata(name + "/package.json");
    const current = JSON.parse(readFileSync(name + "/package.json", "utf8")).version;
    assert.equal(entry.version, nextVersion(current, "patch"));
    assert.equal(entry.version, lock.packages[name].version);
    assert.equal(entry.dependencies["@scrapyard/client"], next);
    assert.equal(entry.dependencies["@scrapyard/protocol"], next);
  }
  assert.equal(updated.has("plugins/scrapyard-core/plugin.json"), false);
});

test("VSIX documentation cannot depend on files above the packaged root", () => {
  assert.throws(() => checkVsixReadme("[Orca](../../docs/orca.md)"), /outside the VSIX/);
  assert.throws(() => checkVsixReadme("![diagram](<../assets/diagram.svg>)"), /outside the VSIX/);
  checkVsixReadme(
    "[Orca](https://github.com/u9401066/scrapyard-harness/blob/v0.61.0/docs/orca.md) [Help](#help)",
  );
});

test("release summaries stay bounded and installation checks reject mismatched artifacts", () => {
  const { release } = versions();
  const doc = readFileSync("README.md", "utf8");
  assert.equal(syncReleaseDoc(doc, release), doc);
  assert.throws(() => syncReleaseDoc(doc + doc, release), /one release block/);
  assert.throws(() => syncReleaseDoc("missing", release), /one release block/);
  assert.equal(
    versions(nextVersion(release.harness, "minor")).release.web,
    nextVersion(release.web, "minor"),
  );
  const id = "scrapyard.scrapyard-vscode-client@";
  const line = id + release.vsix;
  verifyInstalled("other.tool@1.0.0\r\n" + line + "\r\n", release.vsix);
  for (const list of ["", id + "0.13.0", "wrong." + line, line + "\n" + line, line + "0"])
    assert.throws(() => verifyInstalled(list, release.vsix), /exactly one/);
  const info = {
    name: "scrapyard-vscode-client",
    publisher: "scrapyard",
    version: release.vsix,
    scrapyardBuild: { harness: release.harness, client: release.harness },
  };
  verifyPackage(info, release);
  for (const change of [
    { publisher: "wrong" },
    { version: "0.13.0" },
    { scrapyardBuild: {} },
    { scrapyardBuild: { harness: release.harness, client: "0.0.0" } },
    { scrapyardBuild: { harness: "0.0.0", client: release.harness } },
  ])
    assert.throws(() => verifyPackage({ ...info, ...change }, release), /mismatch/);
});

test("normal staged checks only validate versions and never start a release", () => {
  const { version, changed } = versions();
  assert.equal(changed.size, 0);
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(nextVersion("0.9.3", "minor"), "0.10.0");
  assert.equal(nextVersion("0.10.0", "patch"), "0.10.1");
  assert.throws(() => nextVersion("0.9.1-rc.1", "patch"), /stable/);
  assert.throws(() => nextVersion("0.9.1", "major"), /minor or patch/);
});

test("a meter change exercises both agent and chat budgets without a live provider", () => {
  const { tests } = selectChecks(["packages/server/src/model/usage.ts"]);
  for (const file of ["http", "chat-memory", "v04-plugins-and-loop"])
    assert.ok(tests.includes("packages/server/tests/" + file + ".test.ts"));
  assert.ok(tests.every((path) => path.endsWith(".test.ts")));
});

test("cold worktrees check staged, unstaged and new source without running it or starting full suites", async (t) => {
  const { mkdtempSync, rmSync, writeFileSync, symlinkSync, unlinkSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { execFileSync } = await import("node:child_process");
  const { checkWorktree } = await import("./worktree-check.mts");
  const cwd = mkdtempSync(join(tmpdir(), "scrapyard-hook-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-q", "-b", "main");
  const write = (file: string, s: string) => writeFileSync(join(cwd, file), s);
  write("one.ts", "throw Error('must not run');");
  write("two.ts", "export const n=2;");
  write("old.ts", "export const n=1;");
  git("add", ".");
  git("-c", "user.name=fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "fixture");
  write("two.ts", "export const n:number=3;");
  git("add", "two.ts");
  write("one.ts", "throw Error('must still not run');");
  unlinkSync(join(cwd, "old.ts"));
  write("three spaces.mts", "export const x = ;");
  assert.throws(() => checkWorktree(cwd), /syntax check failed/);
  write("three spaces.mts", "export const x=0;");
  assert.equal(checkWorktree(cwd), 3);
  symlinkSync("two.ts", join(cwd, "borrowed.ts"));
  assert.throws(() => checkWorktree(cwd), /symlink/);
  for (const name of ["scrapyard.manifest.yaml", "manifests/scrapyard.manifest.yaml"]) {
    const content = readFileSync(name, "utf8");
    assert.match(content, /command: "git diff --check HEAD --"/);
    assert.match(
      content,
      /command: "node --experimental-strip-types scripts\/worktree-check\.mts"/,
    );
    assert.doesNotMatch(content, /command: "npm (?:test|run lint)"/);
  }
});

test("isolated review hooks can use their own loopback without reaching the host", {
  skip: process.platform !== "linux",
}, async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { createServer } = await import("node:net");
  const { tmpdir } = await import("node:os");
  const { join, resolve } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const cwd = mkdtempSync(join(tmpdir(), "scrapyard-private-hook-"));
  const server = createServer();
  t.after(() => {
    server.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  await new Promise<void>((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ scripts: { precommit: "node check.mjs" } }),
  );
  writeFileSync(
    join(cwd, "check.mjs"),
    `
    import {networkInterfaces} from "node:os";
    import {connect,createServer} from "node:net";
    import assert from "node:assert/strict";
    assert.deepEqual(Object.keys(networkInterfaces()),["lo"]);
    const server=createServer(s=>s.end("private"));
    server.listen(${address.port},"127.0.0.1",()=>{
      connect(${address.port},"127.0.0.1").on("data",b=>console.log(b.toString())).on("end",()=>server.close());
    });
  `,
  );
  const result = execFileSync(
    "/usr/bin/unshare",
    ["--user", "--map-current-user", "--net", "--", resolve(".githooks/pre-commit")],
    { cwd, encoding: "utf8", timeout: 15000 },
  );
  assert.equal(result.trim(), "private");
});

test("agent activity selects the shared dispatch, Web and IDE checks without reordering a release", () => {
  for (const path of [
    "packages/server/src/store/agent-activity.ts",
    "packages/client/src/agent-activity.ts",
    "apps/chat-ui/src/lib/components/AgentActivity.svelte",
    "packages/vscode-client/src/chat-agents.ts",
  ]) {
    const plan = selectChecks([path]);
    assert.ok(plan.flows.includes("chat.agent.activity"));
    assert.ok(plan.tests.includes("packages/server/tests/agent-activity.test.ts"));
    assert.ok(plan.tests.includes("packages/server/tests/multi-agent.test.ts"));
    assert.ok(plan.tests.includes("packages/vscode-client/tests/side-webview.test.ts"));
    assert.ok(plan.tests.includes("packages/vscode-client/tests/conversation.test.ts"));
    assert.equal(plan.allFlows, false);
  }
  assert.deepEqual(
    selectChecks(["releases/v0.78.0.md", "packages/server/src/store/agent-activity.ts"]).flows,
    clientFlows,
  );
});
