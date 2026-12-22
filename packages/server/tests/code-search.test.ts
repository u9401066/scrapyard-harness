import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { searchAst } from "../src/code-search/ast-grep.runner.js";
import { searchHybrid } from "../src/code-search/hybrid-search.js";
import { readSymbol } from "../src/code-search/read-symbol.js";
import { searchText } from "../src/code-search/ripgrep.runner.js";
import { createServices } from "../src/services.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

describe("TypeScript code-search plugin", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
    await fs.mkdir(path.join(fixture.repoPath, "src"), { recursive: true });
    await fs.writeFile(
      path.join(fixture.repoPath, "src/alpha.ts"),
      `export class Worker {
  run() {
    return helper();
  }
}

export function helper(): number {
  return 42;
}
`,
    );
    await fs.writeFile(
      path.join(fixture.repoPath, "src/beta.ts"),
      `import { helper } from "./alpha";

export function entry(): number {
  return helper();
}
`,
    );
    await fs.writeFile(
      path.join(fixture.repoPath, "src/many.ts"),
      Array.from({ length: 80 }, (_, index) => {
        return `export const match${index} = "needle ${"x".repeat(220)}";`;
      }).join("\n"),
    );
    await execa("git", ["add", "."], { cwd: fixture.repoPath });
    await execa("git", ["commit", "-m", "add code search fixture"], {
      cwd: fixture.repoPath,
    });
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("provides a low-token map, guarded text/AST search, graph traversal, and symbol read", async () => {
    const services = createServices(fixture.settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    const runId = services.store.createAgentRun({
      sessionId: session.id,
      role: "explorer",
      modelId: "code-search-test",
      worktreePath: session.worktreePath,
    });
    const scoped = services.pluginBus.scoped({
      sessionId: session.id,
      agentRunId: runId,
      role: "explorer",
      groups: ["filesystem", "search", "lsp"],
    });
    const turn = {
      sessionId: session.id,
      agentRunId: runId,
      objective: "localize helper",
      systemPrompt: "test",
      observations: [],
      artifacts: {},
    };
    expect(
      scoped.list().find((tool) => tool.name === "code_search.search")?.inputSchema,
    ).toMatchObject({
      type: "object",
      properties: expect.objectContaining({ query: expect.any(Object) }),
    });

    const map = await scoped.execute(
      {
        id: randomUUID(),
        name: "code_search.repo_map",
        group: "search",
        arguments: { path: "src", maxTokens: 2_000 },
      },
      turn,
    );
    expect(map).toMatchObject({
      tokenEstimate: expect.any(Number),
      truncated: false,
      text: expect.stringContaining("entry"),
    });

    const text = (await scoped.execute(
      {
        id: randomUUID(),
        name: "code_search.search",
        group: "search",
        arguments: {
          query: "helper",
          mode: "text",
          scope: "src/**",
          maxResults: 10,
        },
      },
      turn,
    )) as Record<string, unknown>;
    expect(text).toMatchObject({ mode: "text" });
    expect(text.matches).toEqual(
      expect.arrayContaining([expect.objectContaining({ file: "src/beta.ts" })]),
    );

    const hybrid = (await scoped.execute(
      {
        id: randomUUID(),
        name: "code_search.search",
        group: "search",
        arguments: {
          query: "Worker helper",
          mode: "hybrid",
          scope: "src/**",
          maxResults: 5,
        },
      },
      turn,
    )) as { semantic: { file: string }[] };
    expect(hybrid.semantic).toEqual(
      expect.arrayContaining([expect.objectContaining({ file: "src/alpha.ts" })]),
    );

    const ast = (await scoped.execute(
      {
        id: randomUUID(),
        name: "code_search.search",
        group: "search",
        arguments: {
          query: "function helper(): number { $$$BODY }",
          mode: "ast",
          language: "typescript",
          scope: "src/**",
          maxResults: 10,
        },
      },
      turn,
    )) as { matches: { file: string; scope?: string }[] };
    expect(ast.matches).toEqual(
      expect.arrayContaining([expect.objectContaining({ file: "src/alpha.ts" })]),
    );

    const graph = (await scoped.execute(
      {
        id: randomUUID(),
        name: "code_search.symbol_nav",
        group: "lsp",
        arguments: {
          action: "traverse",
          entity: "entry",
          direction: "out",
          hops: 2,
          relations: ["contains", "imports", "invokes"],
        },
      },
      turn,
    )) as { text: string };
    expect(graph.text).toContain("function entry");
    expect(graph.text).toContain("function helper");

    const definition = await scoped.execute(
      {
        id: randomUUID(),
        name: "code_search.symbol_nav",
        group: "lsp",
        arguments: {
          action: "definition",
          filePath: "src/beta.ts",
          line: 3,
          character: 10,
        },
      },
      turn,
    );
    expect(definition).toMatchObject({
      results: {
        definitions: [
          expect.objectContaining({
            file: "src/alpha.ts",
            name: "helper",
          }),
        ],
      },
    });

    const diagnostics = await scoped.execute(
      {
        id: randomUUID(),
        name: "code_search.symbol_nav",
        group: "lsp",
        arguments: {
          action: "diagnostics",
          filePath: "src/beta.ts",
        },
      },
      turn,
    );
    expect(diagnostics).toMatchObject({
      results: { diagnostics: [] },
    });

    const symbol = await scoped.execute(
      {
        id: randomUUID(),
        name: "code_search.read_symbol",
        group: "filesystem",
        arguments: { filePath: "src/alpha.ts", symbolName: "helper" },
      },
      turn,
    );
    expect(symbol).toMatchObject({
      file: "src/alpha.ts",
      symbol: "helper",
      content: expect.stringContaining("return 42"),
    });

    const cochange = await scoped.execute(
      {
        id: randomUUID(),
        name: "code_search.search",
        group: "search",
        arguments: {
          query: "src/alpha.ts",
          mode: "cochange",
          maxResults: 5,
        },
      },
      turn,
    );
    expect(cochange).toMatchObject({
      target: "src/alpha.ts",
      files: expect.arrayContaining([expect.objectContaining({ file: "src/beta.ts" })]),
    });
    services.store.close();
  });

  it("returns grouped hit counts instead of overflowing the token budget", async () => {
    const services = createServices(fixture.settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    const runId = services.store.createAgentRun({
      sessionId: session.id,
      role: "explorer",
      modelId: "budget-test",
      worktreePath: session.worktreePath,
    });
    const result = await services.pluginBus
      .scoped({
        sessionId: session.id,
        agentRunId: runId,
        role: "explorer",
        groups: ["search"],
      })
      .execute(
        {
          id: randomUUID(),
          name: "code_search.search",
          group: "search",
          arguments: {
            query: "needle",
            mode: "text",
            scope: "src/**",
            maxResults: 50,
          },
        },
        {
          sessionId: session.id,
          agentRunId: runId,
          objective: "guard output",
          systemPrompt: "test",
          observations: [],
          artifacts: {},
        },
      );
    expect(result).toMatchObject({
      mode: "text",
      matches: [],
      truncated: true,
      directoryCounts: [expect.objectContaining({ directory: "src", count: 80 })],
    });
    services.store.close();
  });
});

describe("worktree-relative search scopes", () => {
  const samples = [
    "src/index.ts",
    "src/level/index.ts",
    "src/level/deep/index.ts",
    "src/level/deep/other.ts",
    "src/a+b/index.ts",
    "src/ab/index.ts",
    "src/[id]/index.ts",
    "src/i/index.ts",
    "src/(group)/index.ts",
    "src/level/deep/index.mts",
    "src2/index.ts",
    "src-old/index.ts",
    "index.ts",
  ];
  const query = "scopeprobe";
  let fx: Awaited<ReturnType<typeof fixtureWorkspace>>;
  let root: string;
  beforeAll(async () => {
    fx = await fixtureWorkspace();
    root = fx.repoPath;
    for (const file of [
      ...samples,
      "src/.env.ts",
      "src/.ssh/key.ts",
      "src/node_modules/p/index.ts",
    ]) {
      const name = path.join(root, file);
      await fs.mkdir(path.dirname(name), { recursive: true });
      await fs.writeFile(name, "export const example = scopeprobe(123);\n");
    }
    await execa("git", ["add", "-f", "--", "src", "src2", "src-old", "index.ts"], { cwd: root });
    await execa("git", ["commit", "-qm", "Synthetic search paths"], { cwd: root });
  });
  afterAll(async () => fx.cleanup());

  const search = async (mode: string, scope: string) => {
    const options = { scope, maxResults: 50 };
    const result =
      mode === "ast"
        ? await searchAst(root, "scopeprobe($A)", options)
        : mode === "hybrid"
          ? await searchHybrid(root, query, options)
          : (await searchText(root, query, options)).matches;
    return result.map((hit) => hit.file).sort();
  };
  describe.each(["text", "ast", "hybrid"])("%s", (mode) => {
    it.each([
      ["src/**", [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]],
      ["src/**/index.ts", [0, 1, 2, 4, 5, 6, 7, 8]],
      ["src/*.ts", [0]],
      ["src/level", [1, 2, 3, 9]],
      ["./src/level/", [1, 2, 3, 9]],
      ["src/a+b/**/index.ts", [4]],
      ["src/ab/**/index.ts", [5]],
      ["src/i/index.ts", [7]],
      ["src/[id]/**", [6]],
      ["src/(group)/index.ts", [8]],
      ["src/**/deep/**", [2, 3, 9]],
      ["src/**/deep/index.{ts,mts}", [2, 9]],
      ["**/index.ts", [0, 1, 2, 4, 5, 6, 7, 8, 10, 11, 12]],
      ["index.ts", [12]],
      ["src/nothing/**", []],
      ["src/.env.ts", []],
      ["src/.ssh/**", []],
    ] as const)("limits %s before ranking or truncation", async (scope, indices) => {
      expect(await search(mode, scope)).toEqual(indices.map((i) => samples[i]).sort());
    });
    it.each([
      "../outside/**",
      "/outside/**",
      "src/../src2/**",
      "C:/outside/**",
      "src\\file",
      "src/\0x",
    ])("rejects an invalid scope %j", async (scope) => {
      await expect(search(mode, scope)).rejects.toThrow(/worktree-relative/);
    });
  });
  it("bounds extension alternatives before invoking a search backend", async () => {
    const extensions = Array.from({ length: 33 }, (_, i) => `ext${i}`);
    await expect(search("text", `*.{${extensions.join(",")}}`)).rejects.toThrow(/at most 32/);
  });
  it("applies the same scope to the text and semantic parts of the agent tool", async () => {
    const services = createServices(fx.settings, new FakePlanningModel());
    try {
      const session = await services.engine.createSession("demo");
      const run = services.store.createAgentRun({
        sessionId: session.id,
        role: "explorer",
        modelId: "scope-test",
        worktreePath: session.worktreePath,
      });
      const identity = { sessionId: session.id, agentRunId: run };
      const tools = services.pluginBus.scoped({
        ...identity,
        role: "explorer",
        groups: ["search"],
      });
      const result = await tools.execute(
        {
          id: randomUUID(),
          name: "code_search.search",
          group: "search",
          arguments: { query, mode: "hybrid", scope: "src/a+b/**/index.ts", maxResults: 1 },
        },
        {
          ...identity,
          objective: "locate scopeprobe",
          systemPrompt: "test",
          observations: [],
          artifacts: {},
        },
      );
      const hit = { file: "src/a+b/index.ts" };
      expect(result).toMatchObject({
        mode: "hybrid",
        text: { matches: [hit], matchCount: 1, fileCount: 1 },
        semantic: [hit],
      });
    } finally {
      services.store.close();
    }
  });
  it("excludes protected paths from the directory counts as well as the returned files", async () => {
    const result = await searchText(root, query, {
      scope: "src/**",
      maxResults: 50,
      maxCharacters: 1,
    });
    expect(result).toMatchObject({ truncated: true, matches: [], matchCount: 10, fileCount: 10 });
    expect(result.directoryCounts?.reduce((sum, d) => sum + d.count, 0)).toBe(10);
  });
  it("keeps untracked source files out of the tracked semantic index", async () => {
    await fs.writeFile(path.join(root, "untracked.ts"), "export const missing = scopeprobe(1);\n");
    expect(await searchHybrid(root, query, { scope: "untracked.ts", maxResults: 1 })).toEqual([]);
  });
  it("keeps search previews within 600 code units without cutting an emoji", async () => {
    const target = path.join(root, "preview.ts");
    const source = `scopeprobe ${"x".repeat(588)}😀ok`;
    await fs.writeFile(target, source);
    await execa("git", ["add", "--", "preview.ts"], { cwd: root });
    const hits = await searchHybrid(root, query, { scope: "preview.ts", maxResults: 1 });
    expect(hits[0]?.text).toBe(source.slice(0, 599));
    expect(await fs.readFile(target, "utf8")).toBe(source);
  });
  it.each(["\r\n", "\n", "\r", "\u2028", "\u2029"])(
    "uses TypeScript source lines for %j",
    async (sep) => {
      const filePath = "numbered.ts";
      const source = [
        "// heading",
        "export function target() {",
        "  return 1;",
        "}",
        "// end",
      ].join(sep);
      await fs.writeFile(path.join(root, filePath), source);
      const request = { filePath, includeContext: false };
      const bySymbol = await readSymbol(root, { ...request, symbolName: "target" });
      const byRange = await readSymbol(root, { ...request, startLine: 2, endLine: 4 });
      for (const result of [bySymbol, byRange]) {
        expect(result).toMatchObject({
          startLine: 2,
          endLine: 4,
          content: "    2 | export function target() {\n    3 |   return 1;\n    4 | }",
        });
      }
      expect(await fs.readFile(path.join(root, filePath), "utf8")).toBe(source);
    },
  );
});
