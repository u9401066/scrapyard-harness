import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/http/app.js";
import { createServices } from "../src/services.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

describe("Code mutation and LSP verification", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
    await fs.writeFile(
      path.join(fixture.repoPath, "alpha.ts"),
      `export function helper(): number {
  return 42;
}

export function missingHelper(): number {
  return 7;
}

export function oldFn(value: number): number {
  return value;
}

export function newFn(value: number): number {
  return value * 2;
}
`,
    );
    await fs.writeFile(
      path.join(fixture.repoPath, "beta.ts"),
      `import { helper, oldFn } from "./alpha";

export function entry(): number {
  return oldFn(helper());
}
`,
    );
    await execa("git", ["add", "."], { cwd: fixture.repoPath });
    await execa("git", ["commit", "-m", "add mutation fixture"], {
      cwd: fixture.repoPath,
    });
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("atomically fuzzy-patches, blocks referenced deletion, and reports introduced diagnostics", async () => {
    const services = createServices(fixture.settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Mutate helper");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const runId = services.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: "mutate-test",
      worktreePath: session.worktreePath,
    });
    const scoped = services.pluginBus.scoped({
      sessionId: session.id,
      agentRunId: runId,
      role: "coder",
      groups: ["filesystem", "lsp"],
    });
    const turn = {
      sessionId: session.id,
      agentRunId: runId,
      objective: "mutate",
      systemPrompt: "test",
      observations: [],
      artifacts: {},
    };
    const fuzzy = (await scoped.execute(
      {
        id: randomUUID(),
        name: "apply_patch",
        group: "filesystem",
        arguments: {
          filePath: "alpha.ts",
          action: "update",
          targetSymbol: "helper",
          patch: "@@\n export function helper(): number {\n-  return 42;\n+  return 43;\n }",
        },
      },
      turn,
    )) as { toolResult: { ok: boolean } };
    expect(fuzzy.toolResult.ok).toBe(true);
    expect(await fs.readFile(path.join(session.worktreePath, "alpha.ts"), "utf8")).toContain(
      "return 43",
    );

    const beforeAtomic = await fs.readFile(path.join(session.worktreePath, "alpha.ts"), "utf8");
    await expect(
      scoped.execute(
        {
          id: randomUUID(),
          name: "apply_patch",
          group: "filesystem",
          arguments: {
            filePath: "alpha.ts",
            action: "update",
            patch: "@@\n-  return 43;\n+  return 44;\n@@\n-  return missing;\n+  return 45;",
          },
        },
        turn,
      ),
    ).rejects.toThrow(/matched 0 locations/);
    expect(await fs.readFile(path.join(session.worktreePath, "alpha.ts"), "utf8")).toBe(
      beforeAtomic,
    );

    await expect(
      scoped.execute(
        {
          id: randomUUID(),
          name: "apply_patch",
          group: "filesystem",
          arguments: {
            filePath: "alpha.ts",
            action: "delete",
          },
        },
        turn,
      ),
    ).rejects.toThrow(/external reference/);
    expect(await fs.readFile(path.join(session.worktreePath, "alpha.ts"), "utf8")).toContain(
      "return 43",
    );

    const broken = (await scoped.execute(
      {
        id: randomUUID(),
        name: "apply_patch",
        group: "filesystem",
        arguments: {
          filePath: "beta.ts",
          action: "update",
          patch:
            "@@\n export function entry(): number {\n-  return oldFn(helper());\n+  return unknownCall(helper());\n }",
        },
      },
      turn,
    )) as { introducedDiagnostics: { code: number; message: string }[] };
    expect(broken.introducedDiagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 2304 })]),
    );
    const check = (await scoped.execute(
      {
        id: randomUUID(),
        name: "lsp_check",
        group: "lsp",
        arguments: {
          scope: "modified_files",
          severity: "error",
        },
      },
      turn,
    )) as { diagnostics: { code: number }[] };
    expect(check.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 2304 })]),
    );
    services.store.close();
  });

  it("previews and applies an all-or-nothing AST rewrite", async () => {
    const services = createServices(fixture.settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Rewrite calls");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const runId = services.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: "mutate-test",
      worktreePath: session.worktreePath,
    });
    const scoped = services.pluginBus.scoped({
      sessionId: session.id,
      agentRunId: runId,
      role: "coder",
      groups: ["filesystem", "lsp"],
    });
    const turn = {
      sessionId: session.id,
      agentRunId: runId,
      objective: "rewrite",
      systemPrompt: "test",
      observations: [],
      artifacts: {},
    };
    const preview = (await scoped.execute(
      {
        id: randomUUID(),
        name: "ast_rewrite",
        group: "filesystem",
        arguments: {
          pattern: "oldFn($A)",
          rewrite: "newFn($A)",
          lang: "typescript",
          scope: "*.ts",
          dryRun: true,
        },
      },
      turn,
    )) as { dryRun: boolean; files: string[]; preview: string };
    expect(preview.dryRun).toBe(true);
    expect(preview.files).toEqual(["beta.ts"]);
    expect(await fs.readFile(path.join(session.worktreePath, "beta.ts"), "utf8")).toContain(
      "oldFn",
    );

    const applied = await scoped.execute(
      {
        id: randomUUID(),
        name: "ast_rewrite",
        group: "filesystem",
        arguments: {
          pattern: "oldFn($A)",
          rewrite: "newFn($A)",
          lang: "typescript",
          scope: "*.ts",
          dryRun: false,
        },
      },
      turn,
    );
    expect(applied).toMatchObject({
      dryRun: false,
      files: ["beta.ts"],
    });
    expect(await fs.readFile(path.join(session.worktreePath, "beta.ts"), "utf8")).toContain(
      "newFn",
    );
    services.store.close();
  });

  it("writes only the selected module family and reports only new errors on clean targets", async () => {
    for (const file of ["typed.mts", "legacy.cts", "other.mjs", "other.cjs"]) {
      await fs.writeFile(path.join(fixture.repoPath, file), "Math.abs(1);\nexistingError();\n");
    }
    await execa("git", ["add", "."], { cwd: fixture.repoPath });
    await execa("git", ["commit", "-qm", "Modules with a prior diagnostic"], {
      cwd: fixture.repoPath,
    });
    const services = createServices(fixture.settings, new FakePlanningModel());
    try {
      const session = await services.engine.createSession("demo");
      await services.engine.generatePlan(session.id, "Rewrite matching calls");
      await services.engine.resolveApproval(
        session.id,
        true,
        services.store.currentPlanSeq(session.id),
      );
      const runId = services.store.createAgentRun({
        sessionId: session.id,
        role: "coder",
        modelId: "mutate-test",
        worktreePath: session.worktreePath,
      });
      const scoped = services.pluginBus.scoped({
        sessionId: session.id,
        agentRunId: runId,
        role: "coder",
        groups: ["filesystem", "lsp"],
      });
      const turn = {
        sessionId: session.id,
        agentRunId: runId,
        objective: "rewrite",
        systemPrompt: "test",
        observations: [],
        artifacts: {},
      };
      for (const [lang, files] of [
        ["typescript", ["legacy.cts", "typed.mts"]],
        ["javascript", ["other.cjs", "other.mjs"]],
      ] as const) {
        const applied = (await scoped.execute(
          {
            id: randomUUID(),
            name: "ast_rewrite",
            group: "filesystem",
            arguments: {
              pattern: "Math.abs($A)",
              rewrite: "Math.floor($A)",
              lang,
              scope: "*.*",
              dryRun: false,
            },
          },
          turn,
        )) as { introducedDiagnostics: unknown[]; files: string[] };
        expect(applied.files.sort()).toEqual(files);
        expect(applied.introducedDiagnostics).toEqual([]);
        for (const file of files)
          expect(await fs.readFile(path.join(session.worktreePath, file), "utf8")).toContain(
            "Math.floor(1)",
          );
      }
      expect(await fs.readFile(path.join(fixture.repoPath, "typed.mts"), "utf8")).toContain(
        "Math.abs(1)",
      );
      const broken = await scoped.execute(
        {
          id: randomUUID(),
          name: "ast_rewrite",
          group: "filesystem",
          arguments: {
            pattern: "Math.floor($A)",
            rewrite: "missingFn($A)",
            lang: "typescript",
            scope: "typed.mts",
            dryRun: false,
          },
        },
        turn,
      );
      expect(broken).toMatchObject({
        introducedDiagnostics: [expect.objectContaining({ file: "typed.mts", code: 2304 })],
      });
    } finally {
      services.store.close();
    }
  });

  it("applies compiler-derived rename and quick-fix edits", async () => {
    const services = createServices(fixture.settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Refactor imports");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const runId = services.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: "lsp-test",
      worktreePath: session.worktreePath,
    });
    const scoped = services.pluginBus.scoped({
      sessionId: session.id,
      agentRunId: runId,
      role: "coder",
      groups: ["filesystem", "lsp"],
    });
    const turn = {
      sessionId: session.id,
      agentRunId: runId,
      objective: "refactor",
      systemPrompt: "test",
      observations: [],
      artifacts: {},
    };
    const renamed = (await scoped.execute(
      {
        id: randomUUID(),
        name: "lsp_refactor",
        group: "lsp",
        arguments: {
          action: "rename_symbol",
          filePath: "alpha.ts",
          line: 0,
          character: 16,
          newName: "renamedHelper",
        },
      },
      turn,
    )) as { changes: number; introducedDiagnostics: unknown[] };
    expect(renamed.changes).toBeGreaterThan(2);
    expect(renamed.introducedDiagnostics).toEqual([]);
    expect(await fs.readFile(path.join(session.worktreePath, "beta.ts"), "utf8")).toContain(
      "renamedHelper",
    );

    await fs.writeFile(path.join(session.worktreePath, "quick.ts"), "missingHelper();\n", "utf8");
    const quickFix = (await scoped.execute(
      {
        id: randomUUID(),
        name: "lsp_refactor",
        group: "lsp",
        arguments: {
          action: "apply_quick_fix",
          filePath: "quick.ts",
          line: 0,
          character: 2,
          fixTitleMatch: "Add import",
        },
      },
      turn,
    )) as { title: string };
    expect(quickFix.title.toLowerCase()).toContain("import");
    expect(await fs.readFile(path.join(session.worktreePath, "quick.ts"), "utf8")).toContain(
      'from "./alpha"',
    );
    services.store.close();
  });

  it("exposes mutation and diagnostic delta through the remote API", async () => {
    const app = createApp(fixture.settings, new FakePlanningModel());
    const created = await app.inject({
      method: "POST",
      url: "/v1/sessions",
      payload: { repoId: "demo" },
    });
    const sessionId = created.json<{ id: string }>().id;
    await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/plan`,
      payload: { objective: "Patch remotely" },
    });
    await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/approval`,
      payload: { approved: true, planSeq: app.services.store.currentPlanSeq(sessionId) },
    });
    const result = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/code/apply-patch`,
      payload: {
        filePath: "alpha.ts",
        action: "update",
        patch: "@@\n export function helper(): number {\n-  return 42;\n+  return 44;\n }",
      },
    });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({
      toolResult: { ok: true },
      introducedDiagnostics: [],
      files: ["alpha.ts"],
    });
    const check = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/lsp/check`,
      payload: { scope: "modified_files", severity: "error" },
    });
    expect(check.statusCode).toBe(200);
    expect(check.json()).toMatchObject({ scope: "modified_files" });
    await app.close();
  });
});

it("[tools.symbol] uses the same unambiguous method boundary for read and repair and never widens a failed target", async () => {
  const fixture = await fixtureWorkspace();
  try {
    const { readSymbol } = await import("../src/code-search/read-symbol.js");
    const { prepareFuzzyPatch } = await import("../src/code-mutate/fuzzy-patch.js");
    const filePath = "work.ts";
    const source =
      "export class First {\n  run() { return 1; }\n}\nexport class Second {\n  run() { return 2; }\n}\n";
    await fs.writeFile(path.join(fixture.repoPath, filePath), source);
    const read = (symbolName: string) =>
      readSymbol(fixture.repoPath, { filePath, symbolName, includeContext: false });
    expect((await read("Second.run")).content).toContain("return 2;");
    await expect(read("run")).rejects.toThrow(/ambiguous/i);
    await expect(read("Wrong.run")).rejects.toThrow(/not found/);
    const patch = (targetSymbol: string, search: string) =>
      prepareFuzzyPatch(fixture.repoPath, {
        filePath,
        action: "update",
        targetSymbol,
        patch: "<<<<<<< SEARCH\n" + search + "\n=======\nreturn 3;\n>>>>>>> REPLACE",
      });
    await expect(patch("Second.run", "return 1;")).rejects.toThrow();
    await expect(patch("Unknown", "return 1;")).rejects.toThrow();
    await expect(patch("run", "return 1;")).rejects.toThrow();
    expect((await patch("Second.run", "return 2;")).newContent).toEqual(
      source.replace("return 2;", "return 3;"),
    );
    await expect(
      prepareFuzzyPatch(fixture.repoPath, {
        action: "update",
        filePath,
        targetSymbol: "First.run",
        patch: "--- a/work.ts\n+++ b/work.ts\n@@ -5 +5 @@\n-return 2;\n+return 3;\n",
      }),
    ).rejects.toThrow();
  } finally {
    await fixture.cleanup();
  }
});
