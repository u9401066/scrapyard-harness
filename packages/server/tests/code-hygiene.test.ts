import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorktreeBackend } from "../src/backends/git-worktree.js";
import { CodeHygieneService } from "../src/code-hygiene/service.js";
import { createServices } from "../src/services.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

describe("CodeHygieneService", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
    await fs.writeFile(
      path.join(fixture.repoPath, "package.json"),
      JSON.stringify({ name: "hygiene-fixture", private: true }),
    );
    await fs.writeFile(
      path.join(fixture.repoPath, "biome.json"),
      JSON.stringify({
        linter: { enabled: true, rules: { preset: "recommended" } },
        formatter: { enabled: true },
      }),
    );
    await execa("git", ["add", "."], { cwd: fixture.repoPath });
    await execa("git", ["commit", "-m", "add hygiene config"], {
      cwd: fixture.repoPath,
    });
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("silently fixes modified files and reports only residual issue delta", async () => {
    const backend = new GitWorktreeBackend(fixture.settings.worktreeRoot, 10);
    const service = new CodeHygieneService(backend, 3_000);
    const badFile = path.join(fixture.repoPath, "bad.ts");
    await fs.writeFile(badFile, "let value=1\nconsole.log(value)\n");
    await service.capture(fixture.repoPath, "patch-1");
    const result = await service.run(
      fixture.repoPath,
      { action: "fix_modified", includeUnsafeFixes: false },
      "patch-1",
    );
    expect(result.adapter).toBe("biome");
    expect(await fs.readFile(badFile, "utf8")).toBe("const value = 1;\nconsole.log(value);\n");
    expect(result.introducedIssues.every((issue) => issue.severity !== "warning")).toBe(true);
    expect(result.timedOut).toBe(false);
  });

  it("blocks new suppression comments including untracked files", async () => {
    const backend = new GitWorktreeBackend(fixture.settings.worktreeRoot, 10);
    const service = new CodeHygieneService(backend, 3_000);
    await fs.writeFile(
      path.join(fixture.repoPath, "cheat.ts"),
      "// @ts-ignore\nmissingSymbol();\n",
    );
    const violations = await service.antiCheat(fixture.repoPath);
    expect(violations).toEqual([expect.stringContaining("@ts-ignore")]);
  });

  it("runs silent hygiene inside postToolUse and leaves the patch committed", async () => {
    const services = createServices(fixture.settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Add formatting fixture");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const result = await services.engine.applyPatch(
      session.id,
      `diff --git a/agent-added.ts b/agent-added.ts
new file mode 100644
--- /dev/null
+++ b/agent-added.ts
@@ -0,0 +1,2 @@
+const value=1
+console.log(value)
`,
    );
    expect(result.ok).toBe(true);
    expect(await fs.readFile(path.join(session.worktreePath, "agent-added.ts"), "utf8")).toBe(
      "const value = 1;\nconsole.log(value);\n",
    );
    expect(result.hooks.some((hook) => hook.command.startsWith("hygiene:"))).toBe(true);
    services.store.close();
  });

  it("rolls back an apply_patch that introduces a suppression escape hatch", async () => {
    const services = createServices(fixture.settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Try suppression");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const result = await services.engine.applyPatch(
      session.id,
      `diff --git a/cheat.ts b/cheat.ts
new file mode 100644
--- /dev/null
+++ b/cheat.ts
@@ -0,0 +1,2 @@
+// @ts-ignore
+missing();
`,
    );
    expect(result.ok, JSON.stringify(result)).toBe(false);
    expect(result.error).toContain("hygiene gate failed");
    await expect(fs.stat(path.join(session.worktreePath, "cheat.ts"))).rejects.toThrow();
    services.store.close();
  });
});
