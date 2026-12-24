import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LspProviderRegistry } from "../src/lsp/registry.js";
import { StdioLspProvider } from "../src/lsp/stdio-provider.js";
import { createServices } from "../src/services.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

describe("LSP provider plugins", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("routes diagnostics, hover, and references through an extensible stdio provider", async () => {
    const script = path.join(fixture.root, "fake-lsp.ts");
    await fs.writeFile(script, FAKE_LSP, "utf8");
    const services = createServices(fixture.settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    const runId = services.store.createAgentRun({
      sessionId: session.id,
      role: "explorer",
      modelId: "lsp-test",
      worktreePath: session.worktreePath,
    });
    const registry = new LspProviderRegistry();
    const provider = new StdioLspProvider(
      {
        id: "fixture-lsp",
        languages: ["typescript"],
        operations: ["getDiagnostics", "hoverType", "findReferences"],
        priority: 10,
        command: process.execPath,
        args: ["--import", path.join(process.cwd(), "node_modules/tsx/dist/loader.mjs"), script],
        pluginRoot: fixture.root,
        pluginDataDir: fixture.settings.pluginDataDir,
      },
      services.store,
    );
    registry.register(provider);
    const scope = {
      sessionId: session.id,
      agentRunId: runId,
      role: "explorer" as const,
      groups: ["lsp"] as const,
    };
    const uri = pathToFileURL(path.join(session.worktreePath, "hello.txt")).href;
    await expect(
      registry.call("lsp", "getDiagnostics", { uri, language: "typescript" }, scope),
    ).resolves.toEqual([
      expect.objectContaining({
        message: "fixture diagnostic",
        severity: 2,
      }),
    ]);
    await expect(
      registry.call(
        "lsp",
        "hoverType",
        { uri, line: 0, character: 1, language: "typescript" },
        scope,
      ),
    ).resolves.toMatchObject({
      contents: { kind: "plaintext", value: "fixture hover" },
    });
    await expect(
      registry.call(
        "lsp",
        "findReferences",
        { uri, line: 0, character: 1, language: "typescript" },
        scope,
      ),
    ).resolves.toEqual([expect.objectContaining({ uri })]);
    await expect(
      registry.call("lsp", "getDiagnostics", { uri }, { ...scope, sessionId: "other" }),
    ).rejects.toThrow();
    const alias = path.join(session.worktreePath, "indirect.txt");
    await fs.symlink(path.join(session.worktreePath, "hello.txt"), alias);
    await expect(
      registry.call("lsp", "getDiagnostics", { uri: pathToFileURL(alias).href }, scope),
    ).rejects.toThrow();
    expect(registry.catalog()).toEqual([
      expect.objectContaining({ id: "fixture-lsp", kind: "stdio" }),
    ]);
    await registry.close();
    services.store.close();
  });

  it("installs an LSP provider from an Agent Plugin extension without core changes", async () => {
    const pluginRoot = path.join(fixture.root, "plugins", "typescript-lsp");
    await fs.mkdir(path.join(pluginRoot, "io.scrapyard.harness"), { recursive: true });
    await fs.writeFile(
      path.join(pluginRoot, "plugin.json"),
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name: "typescript-lsp",
        version: "1.0.0",
        license: "Apache-2.0",
        extensions: {
          "io.scrapyard.harness": {
            entrypoint: "io.scrapyard.harness/extension.json",
          },
        },
      }),
    );
    await fs.writeFile(
      path.join(pluginRoot, "io.scrapyard.harness", "extension.json"),
      JSON.stringify({
        schemaVersion: "1",
        tools: [],
        prompts: [],
        agents: [],
        lspProviders: [
          {
            id: "typescript-stdio",
            kind: "stdio",
            languages: ["typescript", "javascript"],
            operations: ["getDiagnostics", "getDefinition", "hoverType"],
            priority: 20,
            command: process.execPath,
            args: ["-e", ""],
          },
        ],
      }),
    );
    const services = createServices(
      {
        ...fixture.settings,
        pluginPaths: [pluginRoot],
      },
      new FakePlanningModel(),
    );
    expect(services.lspProviders.catalog()).toContainEqual({
      id: "typescript-stdio",
      kind: "stdio",
      languages: ["typescript", "javascript"],
      operations: ["getDiagnostics", "getDefinition", "hoverType"],
      priority: 20,
    });
    services.store.close();
  });
});

const FAKE_LSP = String.raw`
let buffer = Buffer.alloc(0);

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const marker = buffer.indexOf("\r\n\r\n");
    if (marker < 0) return;
    const header = buffer.subarray(0, marker).toString();
    const match = header.match(/Content-Length:\s*(\d+)/i);
    if (!match) throw new Error("missing Content-Length");
    const length = Number(match[1]);
    if (buffer.length < marker + 4 + length) return;
    const body = buffer.subarray(marker + 4, marker + 4 + length);
    buffer = buffer.subarray(marker + 4 + length);
    const request = JSON.parse(body.toString());
    if (request.id === undefined) continue;
    let result;
    if (request.method === "initialize") {
      result = { capabilities: { hoverProvider: true, referencesProvider: true, diagnosticProvider: {} } };
    } else if (request.method === "shutdown") {
      result = null;
    } else if (request.method === "textDocument/diagnostic") {
      result = {
        kind: "full",
        items: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, message: "fixture diagnostic", severity: 2 }],
      };
    } else if (request.method === "textDocument/hover") {
      result = { contents: { kind: "plaintext", value: "fixture hover" } };
    } else if (request.method === "textDocument/references") {
      result = [{ uri: request.params.textDocument.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }];
    } else {
      result = null;
    }
    const response = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
    process.stdout.write("Content-Length: " + response.length + "\r\n\r\n");
    process.stdout.write(response);
  }
});
`;

it("[fleet.provider] selects a compatible available provider before dispatch and never retries a failed invocation elsewhere", async () => {
  const scope = {
    sessionId: "s",
    agentRunId: "a",
    role: "explorer" as const,
    groups: ["lsp"] as const,
  };
  const registry = new LspProviderRegistry();
  const calls: string[] = [];
  let online = false;
  const def = { operations: ["getDiagnostics" as const], languages: ["python"] };
  registry.register({
    ...def,
    id: "vscode",
    kind: "vscode-node",
    priority: 1,
    available: () => online,
    invoke: async () => {
      calls.push("vscode");
      throw Error("lost");
    },
  });
  registry.register({
    ...def,
    id: "local",
    kind: "stdio",
    priority: 2,
    invoke: async () => {
      calls.push("local");
      return true;
    },
  });
  const call = (extra: Record<string, unknown> = {}) =>
    registry.call("lsp", "getDiagnostics", { uri: "file:///example.py", ...extra }, scope);
  await expect(call()).resolves.toBe(true);
  for (const input of [
    { provider: "vscode" },
    { provider: 1 },
    { provider: "" },
    { language: "go" },
    { operation: "hoverType" },
    { uri: "file:///example.rs" },
  ])
    await expect(call(input)).rejects.toThrow();
  online = true;
  await expect(call()).rejects.toThrow("lost");
  expect(calls).toEqual(["local", "vscode"]);
});
