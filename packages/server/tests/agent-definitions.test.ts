import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("AgentDefinitionRegistry", () => {
  it("never leaks one repository's override into another session", async () => {
    const root = await fs.mkdtemp(path.join(tmpdir(), "scrapyard-agents-"));
    roots.push(root);
    const directory = path.join(root, ".scrapyard", "agents");
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(
      path.join(directory, "coder.md"),
      `---
name: coder
role: coder
description: Project-specific coder
toolGroups:
  - filesystem
  - git
modelRoute: project-coder
maxParallel: 1
bestOfN: 4
---
Project-specific immutable prompt.
`,
      "utf8",
    );
    const registry = new AgentDefinitionRegistry();
    const project = await registry.loadProjectDefinitions(root);
    expect(registry.forRole("coder", project).bestOfN).toBe(4);
    expect(registry.forRole("coder").bestOfN).toBe(2);
    expect(registry.forRole("coder").toolNames).toEqual(
      expect.arrayContaining([
        "apply_patch",
        "ast_rewrite",
        "lsp_check",
        "lsp_refactor",
        "code_hygiene",
        "terminal.exec",
        "terminal.session",
        "skills.activate",
        "mcp.call",
      ]),
    );
    expect(registry.forRole("explorer").toolNames).toEqual(
      expect.arrayContaining([
        "code_search.repo_map",
        "filesystem.read_file",
        "git.status",
        "lsp.call",
        "skills.activate",
      ]),
    );
    expect(registry.forRole("verifier").toolNames).toEqual(
      expect.arrayContaining([
        "git.diff",
        "lsp_check",
        "terminal.exec",
        "code_hygiene",
        "skills.activate",
      ]),
    );
  });
});
