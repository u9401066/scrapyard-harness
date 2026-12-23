// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareAstRewrite } from "../src/code-mutate/ast-rewrite.js";
import { searchHybrid } from "../src/code-search/hybrid-search.js";
import { searchText } from "../src/code-search/ripgrep.runner.js";
import { fixtureWorkspace } from "./helpers.js";
import { rewriteExercises } from "./rewrite-exercises.js";

describe("evidence and edit fidelity", () => {
  let fx: Awaited<ReturnType<typeof fixtureWorkspace>>;
  beforeEach(async () => {
    fx = await fixtureWorkspace();
    await mkdir(join(fx.repoPath, "src"));
  });
  afterEach(async () => fx.cleanup());
  const preview = (pattern = "oldSend($$$ARGS)", rewrite = "newSend($$$ARGS)") =>
    prepareAstRewrite(fx.repoPath, {
      pattern,
      rewrite,
      lang: "typescript",
      scope: "src/*.ts",
      dryRun: true,
    });
  const apply = (patch: string) =>
    execFileSync("git", ["apply", "--whitespace=error", "-"], {
      cwd: fx.repoPath,
      input: patch,
      stdio: "pipe",
    });
  it.each(rewriteExercises)(
    "preserves the original arguments and unrelated bytes for $id",
    async ({ files, expected }) => {
      for (const [file, text] of Object.entries(files))
        await writeFile(join(fx.repoPath, file), text);
      const result = await preview();
      expect(result.files.sort()).toEqual(Object.keys(files).sort());
      for (const file of Object.keys(files))
        expect(await readFile(join(fx.repoPath, file), "utf8")).toBe(files[file]);
      apply(result.patch);
      for (const file of Object.keys(files))
        expect(await readFile(join(fx.repoPath, file), "utf8")).toBe(expected[file]);
    },
  );
  it("keeps empty calls, non-ASCII offsets, spread syntax and partial lists", async () => {
    const file = join(fx.repoPath, "src/lists.ts");
    const source = 'const label = "🦊"; oldSend(  ); oldSend( 1, /* 漢 */ ...args, );\n';
    await writeFile(file, source);
    apply((await preview()).patch);
    expect(await readFile(file, "utf8")).toBe(source.replaceAll("oldSend", "newSend"));
    await writeFile(file, "oldSend(first, other, /* note */ rest);\n");
    apply((await preview("oldSend($A, $$$REST)", "newSend($$$REST, $A)")).patch);
    expect(await readFile(file, "utf8")).toBe("newSend(other, /* note */ rest, first);\n");
  });
  it("refuses overlapping edits before silently dropping a nested rewrite", async () => {
    await writeFile(join(fx.repoPath, "src/nested.ts"), "oldSend(oldSend(1), 2);\n");
    await expect(preview()).rejects.toThrow(/overlap/i);
  });
  it("keeps the search hit beyond a long header in both bounded results", async () => {
    const file = "src/handler.ts";
    const source =
      "// " + "🦊".repeat(510) + " calculateShippingTax = 73\n" + "// padding\n".repeat(80);
    await writeFile(join(fx.repoPath, file), source);
    execFileSync("git", ["add", file], { cwd: fx.repoPath });
    const hybrid = await searchHybrid(fx.repoPath, "calculateShippingTax", { maxResults: 2 });
    const text = await searchText(fx.repoPath, "calculateShippingTax", { maxResults: 2 });
    expect(hybrid[0]?.text).toContain("calculateShippingTax = 73");
    expect(text.matches[0]?.text).toContain("calculateShippingTax = 73");
    expect(text.matches[0]?.column).toBe(Buffer.byteLength(source.split("calculate")[0] ?? "") + 1);
    for (const [fragment, limit] of [
      [hybrid[0]?.text, 600],
      [text.matches[0]?.text, 500],
    ] as const) {
      expect(fragment?.length).toBeLessThanOrEqual(limit);
      expect(fragment).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    }
  });
  it("can anchor a multiword query in the body without a literal phrase", async () => {
    await writeFile(
      join(fx.repoPath, "src/words.ts"),
      "// heading\n".repeat(130) + "// dispatch invoice pending\n",
    );
    execFileSync("git", ["add", "src/words.ts"], { cwd: fx.repoPath });
    const rows = await searchHybrid(fx.repoPath, "invoice dispatch", { maxResults: 1 });
    expect(rows[0]?.text).toContain("dispatch invoice pending");
  });
});
