import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
