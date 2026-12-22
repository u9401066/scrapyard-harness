import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorktreeBackend } from "../src/backends/git-worktree.js";
import { CodeHygieneService } from "../src/code-hygiene/service.js";
import { prepareAstRewrite } from "../src/code-mutate/ast-rewrite.js";
import { compareFile } from "../src/code-review/structural-diff.js";
import { searchAst } from "../src/code-search/ast-grep.runner.js";
import { RepositoryGraph } from "../src/code-search/repo-graph.js";
import { buildRepoMap } from "../src/code-search/repo-map.js";
import { TypeScriptLanguageService } from "../src/code-search/typescript-language-service.js";
import { trackedSourceFiles } from "../src/code-search/workspace.js";
import { fixtureWorkspace } from "./helpers.js";

const modules = ["mts", "cts", "mjs", "cjs"];
const scripts = ["ts", "tsx", "js", "jsx", ...modules];
const sample = "export function entry() { return oldFn(1); }\n";
const names = (extensions: readonly string[]) => extensions.map((e) => "entry." + e).sort();

describe("module file coverage", () => {
  let fx: Awaited<ReturnType<typeof fixtureWorkspace>>;
  let root: string;
  beforeEach(async () => {
    fx = await fixtureWorkspace();
    root = fx.repoPath;
    for (const name of names([...scripts, "txt", "mts.bak"])) {
      await fs.writeFile(path.join(root, name), sample);
    }
    await execa("git", ["add", "."], { cwd: root });
    await execa("git", ["commit", "-qm", "Module fixtures"], { cwd: root });
  });
  afterEach(async () => fx.cleanup());

  it.each([
    ["typescript", ["ts", "mts", "cts"]],
    ["tsx", ["tsx"]],
    ["javascript", ["js", "jsx", "mjs", "cjs"]],
  ] as const)("previews only %s matches and preserves the source", async (lang, ext) => {
    const result = await prepareAstRewrite(root, {
      lang,
      scope: "entry.*",
      pattern: "oldFn($A)",
      rewrite: "newFn($A)",
      dryRun: true,
    });
    expect(result.files.sort()).toEqual(names(ext));
    expect(result.matchCount).toBe(ext.length);
    for (const diff of result.diffs) expect(diff.patch).toContain("return newFn(1)");
    expect((await execa("git", ["status", "--porcelain"], { cwd: root })).stdout).toBe("");
  });

  it("discovers every script but excludes unrelated extensions in scoped search", async () => {
    expect(await trackedSourceFiles(root)).toEqual(names(scripts));
    const hits = await searchAst(root, "oldFn($A)", { maxResults: 20 });
    expect(hits.map((h) => h.file).sort()).toEqual(names(scripts));
    for (const [language, ext] of [
      ["typescript", ["ts", "mts", "cts"]],
      ["javascript", ["js", "mjs", "cjs"]],
      ["jsx", ["jsx"]],
      ["tsx", ["tsx"]],
    ] as const) {
      const scoped = await searchAst(root, "oldFn($A)", {
        language,
        scope: "entry.*",
        maxResults: 20,
      });
      expect(scoped.map((h) => h.file).sort()).toEqual(names(ext));
    }
    const map = await buildRepoMap(root, { maxTokens: 4096 });
    expect(
      map.entities
        .filter((e) => e.name === "entry")
        .map((e) => e.file)
        .sort(),
    ).toEqual(names(scripts));
  });

  it("runs the normal diagnostic and structural review on module files", async () => {
    const service = new TypeScriptLanguageService();
    for (const file of names(modules)) {
      const result = await service.query(root, { filePath: file, action: "diagnostics" });
      expect(result.results).toMatchObject({
        diagnostics: expect.arrayContaining([expect.objectContaining({ file, code: 2304 })]),
      });
      const changes = compareFile(file, sample, sample.replace("oldFn", "newFn")).changes;
      expect(changes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "entry", entityKind: "function" }),
        ]),
      );
    }
  });

  it("keeps generated trees and symbolic links out of search and rewrite", async () => {
    await fs.mkdir(path.join(root, "nested/dist"), { recursive: true });
    await fs.writeFile(path.join(root, "nested/dist/generated.mts"), sample);
    await fs.symlink("entry.mts", path.join(root, "again.mts"));
    const hits = await searchAst(root, "oldFn($A)", { maxResults: 50, scope: "**/*.mts" });
    expect(hits.map((h) => h.file)).toEqual(["entry.mts"]);
    const preview = await prepareAstRewrite(root, {
      lang: "typescript",
      scope: "**/*.mts",
      dryRun: true,
      pattern: "oldFn($A)",
      rewrite: "newFn($A)",
    });
    expect(preview.files).toEqual(["entry.mts"]);
  });

  it("resolves relative module imports back to the tracked TypeScript sources", async () => {
    await fs.writeFile(
      path.join(root, "client.mts"),
      'import "./library.mjs";\nimport "./legacy.cjs";\n',
    );
    await fs.writeFile(path.join(root, "library.mts"), "export const a = 1;\n");
    await fs.writeFile(path.join(root, "legacy.cts"), "export const b = 2;\n");
    await execa("git", ["add", "client.mts", "library.mts", "legacy.cts"], { cwd: root });
    const graph = await RepositoryGraph.build(root);
    const result = graph.traverse("client.mts", {
      direction: "out",
      hops: 1,
      relations: ["imports"],
    });
    expect(result.text).toContain("library.mts");
    expect(result.text).toContain("legacy.cts");
  });

  it("formats each module type through the regular hygiene adapter", async () => {
    const service = new CodeHygieneService(
      new GitWorktreeBackend(fx.settings.worktreeRoot, 10),
      3000,
    );
    for (const file of names(modules))
      await fs.writeFile(path.join(root, file), "const value=1\nconsole.log(value)\n");
    const result = await service.run(root, { action: "fix_modified", includeUnsafeFixes: false });
    expect(result.adapter).toBe("biome");
    for (const file of names(modules))
      expect(await fs.readFile(path.join(root, file), "utf8")).toEqual(
        "const value = 1;\nconsole.log(value);\n",
      );
  });
});
