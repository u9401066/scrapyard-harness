import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AgentPluginLoadError,
  AgentPluginLoader,
  AgentPluginRegistry,
  MCP_SCHEMA_ID,
  PLUGIN_SCHEMA_ID,
} from "../src/index.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("AgentPluginLoader", () => {
  it("[toon.scope] loads the TOON message codec without granting a tool or starting MCP", () => {
    const plugin = new AgentPluginLoader().load(path.resolve("plugins/scrapyard-toon"));
    expect(plugin.diagnostics).toEqual([]);
    expect(plugin.harnessExtension?.messageCodec).toEqual({
      kind: "toon",
      maxObservationChars: 8000,
      workingMemory: {
        pruneAfterTurns: 3,
        maxIndexChars: 16000,
        beforeCompact: { keepBatches: 0 },
        afterCompact: { minimumSavingsPercent: 3 },
      },
    });
    expect(plugin.skills.map((skill) => skill.name)).toEqual(["toon"]);
    expect(plugin.harnessExtension?.tools).toEqual([]);
    expect(plugin.mcpServers).toEqual([]);
  });

  it.each([
    ["unrelated", { kind: "toon", maxObservationChars: 8000 }],
    ["scrapyard-toon", undefined],
    [
      "scrapyard-toon",
      {
        kind: "toon",
        maxObservationChars: 8000,
        workingMemory: {
          pruneAfterTurns: 3,
          maxIndexChars: 16000,
          beforeCompact: { keepBatches: 2, command: "echo deny" },
        },
      },
    ],
    [
      "scrapyard-toon",
      {
        kind: "toon",
        maxObservationChars: 8000,
        workingMemory: {
          pruneAfterTurns: 3,
          maxIndexChars: 16000,
          afterCompact: { minimumSavingsPercent: 101 },
        },
      },
    ],
    [
      "scrapyard-toon",
      {
        kind: "toon",
        maxObservationChars: 8000,
        workingMemory: { pruneAfterTurns: 0, maxIndexChars: 16000 },
      },
    ],
    [
      "scrapyard-toon",
      {
        kind: "toon",
        maxObservationChars: 8000,
        workingMemory: { pruneAfterTurns: 3, maxIndexChars: 17000 },
      },
    ],
    ["scrapyard-toon", { kind: "json", maxObservationChars: 8000 }],
    ["scrapyard-toon", { kind: "toon", maxObservationChars: 9000 }],
    ["scrapyard-toon", { kind: "toon", maxObservationChars: 8000, executable: "custom" }],
  ])("rejects unauthorized or invalid codec declarations in %s", async (name, messageCodec) => {
    const root = await pluginRoot();
    const entrypoint = "io.scrapyard.harness/extension.json";
    await writeJson(root, "plugin.json", {
      $schema: PLUGIN_SCHEMA_ID,
      name,
      extensions: { "io.scrapyard.harness": { entrypoint } },
    });
    await writeJson(root, entrypoint, { schemaVersion: "1", messageCodec });
    const loaded = new AgentPluginLoader().load(root);
    expect(loaded.harnessExtension).toBeUndefined();
    expect(loaded.diagnostics).toContainEqual(
      expect.objectContaining({
        severity: "error",
        code: "invalid-scrapyard-extension",
      }),
    );
  });

  it("[assembly.declaration] limits assembly metadata to classifications, never commands or permissions", async () => {
    const root = await pluginRoot();
    const entrypoint = "io.scrapyard.harness/extension.json";
    await writeJson(root, "plugin.json", {
      $schema: PLUGIN_SCHEMA_ID,
      name: "fixture",
      extensions: { "io.scrapyard.harness": { entrypoint } },
    });
    const assembly = { layer: "extension", maturity: "prototype" };
    await writeJson(root, entrypoint, { schemaVersion: "1", assembly });
    const loader = new AgentPluginLoader();
    expect(loader.load(root).harnessExtension).toMatchObject({ assembly, tools: [] });
    await writeJson(root, entrypoint, {
      schemaVersion: "1",
      assembly: { ...assembly, grant: true },
    });
    expect(loader.load(root).harnessExtension).toBeUndefined();
  });
  it("validates the built-in portable plugin package", () => {
    const loaded = new AgentPluginLoader().load(
      path.join(process.cwd(), "plugins", "scrapyard-core"),
    );
    expect(loaded.manifest.name).toBe("scrapyard-core");
    expect(loaded.skills.map((skill) => skill.name).sort()).toEqual([
      "filesystem",
      "git",
      "lsp",
      "mcp",
      "search",
      "shell",
    ]);
    expect(loaded.mcpServers).toHaveLength(1);
    expect(loaded.harnessExtension?.tools.map((tool) => tool.name)).toContain(
      "filesystem.read_file",
    );
    expect(loaded.diagnostics.filter((diagnostic) => diagnostic.severity === "error")).toEqual([]);
  });

  it("[plugin.discovery] loads portable manifest, immediate skills, and independent MCP entries", async () => {
    const root = await pluginRoot();
    await writeJson(root, "plugin.json", {
      $schema: PLUGIN_SCHEMA_ID,
      name: "scrapyard-fixture",
      version: "1.0.0",
      license: "Apache-2.0",
      ignored_by_portable_core: "reported and removed",
      extensions: { "io.scrapyard.harness": { tools: [] } },
    });
    await writeSkill(root, "greet", {
      name: "greet",
      description: "Greet a coding agent when requested.",
    });
    await writeJson(root, "mcp.json", {
      $schema: MCP_SCHEMA_ID,
      mcpServers: {
        local: {
          type: "streamable-http",
          url: "http://localhost:8080/mcp",
        },
        invalid: {
          type: "streamable-http",
          url: "http://example.com/mcp",
        },
      },
    });

    const loaded = new AgentPluginLoader().load(root);
    expect(loaded.manifest.name).toBe("scrapyard-fixture");
    expect(loaded.skills.map((skill) => skill.name)).toEqual(["greet"]);
    expect(loaded.mcpServers.map((server) => server.name)).toEqual(["local"]);
    expect(loaded.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(
      expect.arrayContaining(["unknown-manifest-field", "invalid-mcp-server"]),
    );
  });

  it("[plugin.containment] rejects a plugin manifest outside the plugin root through a symlink", async () => {
    const root = await pluginRoot();
    const outsideRoot = await pluginRoot();
    const outside = path.join(outsideRoot, "outside-plugin.json");
    await fs.writeFile(
      outside,
      JSON.stringify({ $schema: PLUGIN_SCHEMA_ID, name: "outside-plugin" }),
    );
    await fs.symlink(outside, path.join(root, "plugin.json"));
    expect(() => new AgentPluginLoader().load(root)).toThrow(AgentPluginLoadError);
  });

  it("[skills.isolate] skips malformed skills while loading valid independent components", async () => {
    const root = await pluginRoot();
    await writeJson(root, "plugin.json", {
      $schema: PLUGIN_SCHEMA_ID,
      name: "partial-plugin",
    });
    await fs.mkdir(path.join(root, "skills", "wrong-name"), { recursive: true });
    await fs.writeFile(
      path.join(root, "skills", "wrong-name", "SKILL.md"),
      "---\nname: other-name\ndescription: Invalid parent name.\n---\nBody\n",
    );
    await writeSkill(root, "valid-skill", {
      name: "valid-skill",
      description: "A valid independent skill.",
    });
    const loaded = new AgentPluginLoader().load(root);
    expect(loaded.skills.map((skill) => skill.name)).toEqual(["valid-skill"]);
    expect(loaded.diagnostics).toContainEqual(
      expect.objectContaining({ component: "skills", code: "invalid-skill" }),
    );
  });

  it("[skills.activate] progressively discloses metadata and activates only the selected skill", async () => {
    const root = await pluginRoot();
    await writeJson(root, "plugin.json", {
      $schema: PLUGIN_SCHEMA_ID,
      name: "skills-plugin",
    });
    await writeSkill(root, "review", {
      name: "review",
      description: "Review a patch with deterministic evidence.",
      body: "Read the diff and test report.\nNever read chain-of-thought.",
    });
    const registry = new AgentPluginRegistry();
    registry.loadPath(root);
    expect(registry.skillCatalog()).toEqual([
      expect.objectContaining({
        name: "review",
        description: "Review a patch with deterministic evidence.",
      }),
    ]);
    expect(registry.skillCatalog()[0]).not.toHaveProperty("instructions");
    const activated = registry.activateSkill("review");
    expect(activated.instructions).toBe(
      "Read the diff and test report.\nNever read chain-of-thought.",
    );
    expect(activated.instructions).not.toContain("name: review");
  });
});

async function pluginRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(tmpdir(), "agent-plugin-"));
  roots.push(root);
  return root;
}

async function writeJson(root: string, relativePath: string, value: unknown): Promise<void> {
  const filePath = path.join(root, relativePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(value, null, 2), "utf8");
}

async function writeSkill(
  root: string,
  directory: string,
  input: {
    name: string;
    description: string;
    body?: string;
  },
): Promise<void> {
  const skillDirectory = path.join(root, "skills", directory);
  await fs.mkdir(skillDirectory, { recursive: true });
  await fs.writeFile(
    path.join(skillDirectory, "SKILL.md"),
    `---
name: ${input.name}
description: ${input.description}
license: Apache-2.0
---
${input.body ?? "Use the skill instructions independently of the package source."}
`,
    "utf8",
  );
}
