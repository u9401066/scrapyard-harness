import { constants, promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import { type AgentDefinition, type AgentRole, agentDefinitionSchema } from "@scrapyard/protocol";
import { parse } from "yaml";
import { WorkflowConflictError } from "../errors.js";

const DEFAULT_DEFINITIONS: AgentDefinition[] = [
  {
    name: "explorer",
    role: "explorer",
    description:
      "Read-only OpenCode-style reconnaissance: map dependencies, risks, and verification surfaces.",
    toolGroups: ["filesystem", "git", "search", "lsp", "mcp"],
    toolNames: [
      "code_search.repo_map",
      "code_search.search",
      "code_search.symbol_nav",
      "code_search.read_symbol",
      "filesystem.read_file",
      "filesystem.list_dir",
      "git.status",
      "git.log",
      "git.show",
      "git.blame",
      "git.branch_diff",
      "github.issue_read",
      "github.pr_checks",
      "lsp.call",
      "skills.activate",
      "goals.inspect",
      "goals.propose_revision",
      "goals.propose_options",
      "reasoning.checkpoint",
      "reasoning.critique",
      "mcp.search_tools",
    ],
    modelRoute: "explorer",
    systemPrompt:
      "Explore independently and return only a structured summary, relevant files, and risks. Never propose or apply a patch. Keep the evidence bounded.",
    maxParallel: 4,
    bestOfN: 1,
  },
  {
    name: "coder",
    role: "coder",
    description:
      "Codex-style patch-first implementation on an isolated worktree, with deterministic hooks.",
    toolGroups: ["filesystem", "git", "shell", "search", "lsp", "mcp"],
    toolNames: [
      "code_search.repo_map",
      "code_search.search",
      "code_search.read_symbol",
      "filesystem.read_file",
      "filesystem.list_dir",
      "filesystem.move",
      "git.status",
      "git.log",
      "git.branch_diff",
      "git.commit",
      "github.issue_read",
      "github.pr_checks",
      "github.pr_create",
      "apply_patch",
      "ast_rewrite",
      "lsp_check",
      "lsp_refactor",
      "code_hygiene",
      "terminal.exec",
      "terminal.session",
      "skills.activate",
      "mcp.search_tools",
      "mcp.call",
      "goals.inspect",
      "goals.propose_revision",
      "goals.propose_options",
      "goals.verify_subgoal",
      "reasoning.checkpoint",
      "reasoning.critique",
    ],
    modelRoute: "coder",
    systemPrompt:
      "Implement the assigned task in the provided isolated worktree using the structured mutation and verification tools. Do not access network, credentials, or unrelated paths.",
    maxParallel: 2,
    bestOfN: 2,
  },
  {
    name: "verifier",
    role: "verifier",
    description:
      "Independent verifier that reviews diff, diagnostics, and test evidence without coder reasoning.",
    toolGroups: ["filesystem", "git", "shell", "lsp", "search"],
    toolNames: [
      "git.status",
      "git.diff",
      "git.log",
      "git.show",
      "git.branch_diff",
      "github.pr_checks",
      "filesystem.read_file",
      "filesystem.list_dir",
      "code_search.symbol_nav",
      "lsp_check",
      "terminal.exec",
      "code_hygiene",
      "skills.activate",
      "goals.inspect",
      "goals.propose_revision",
      "goals.propose_options",
      "goals.verify_subgoal",
      "reasoning.checkpoint",
      "reasoning.critique",
    ],
    modelRoute: "verifier",
    systemPrompt:
      "Review only the final diff, diagnostics, and deterministic test result. Report concrete correctness, scope, and safety failures. Do not rewrite history.",
    maxParallel: 1,
    bestOfN: 1,
  },
];

export class AgentDefinitionRegistry {
  private readonly defaults = new Map<string, AgentDefinition>(
    DEFAULT_DEFINITIONS.map((definition) => [definition.name, definition]),
  );
  private readonly installed = new Map<string, AgentDefinition>();

  get(name: string, projectDefinitions: readonly AgentDefinition[] = []): AgentDefinition {
    const definitions = this.merged(projectDefinitions);
    const definition = definitions.find((candidate) => candidate.name === name);
    if (!definition) {
      throw new Error(`agent definition ${JSON.stringify(name)} was not found`);
    }
    return definition;
  }

  forRole(role: AgentRole, projectDefinitions: readonly AgentDefinition[] = []): AgentDefinition {
    const definition = this.merged(projectDefinitions).find((candidate) => candidate.role === role);
    if (!definition) {
      throw new Error(`agent definition for role ${JSON.stringify(role)} was not found`);
    }
    return definition;
  }

  list(projectDefinitions: readonly AgentDefinition[] = []): AgentDefinition[] {
    return this.merged(projectDefinitions);
  }

  async loadProjectDefinitions(worktreePath: string): Promise<AgentDefinition[]> {
    try {
      if (!(await fs.lstat(worktreePath)).isDirectory()) throw Error("Invalid worktree");
      let directory = await fs.realpath(worktreePath);
      for (const component of [".scrapyard", "agents"]) {
        directory = path.join(directory, component);
        try {
          if (
            !(await fs.lstat(directory)).isDirectory() ||
            (await fs.realpath(directory)) !== directory
          )
            throw Error("Invalid agent directory");
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
          throw error;
        }
      }
      const definitions: AgentDefinition[] = [];
      for (const name of (await fs.readdir(directory)).sort()) {
        if (!name.endsWith(".md")) continue;
        const file = path.join(directory, name);
        const expected = await fs.lstat(file);
        if (!expected.isFile() || (await fs.realpath(file)) !== file)
          throw Error("Invalid agent file");
        const fd = await fs.open(
          file,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const actual = await fd.stat();
          if (!actual.isFile() || actual.dev !== expected.dev || actual.ino !== expected.ino)
            throw Error("Agent file changed");
          definitions.push(parseDefinition(await fd.readFile("utf8"), name));
        } finally {
          await fd.close();
        }
      }
      return definitions;
    } catch {
      // YAML/Zod diagnostics and filesystem errors may contain private prompt text or paths.
      throw new WorkflowConflictError("無法安全載入專案 Agent 定義，請檢查角色檔案與格式。");
    }
  }

  private readonly providers = new Map<string, string>();
  providerFor(name: string) {
    return this.providers.get(name);
  }
  loadInstalledDefinitions(filePaths: readonly string[], owner?: string): AgentDefinition[] {
    const definitions: AgentDefinition[] = [];
    for (const filePath of filePaths) {
      const definition = parseDefinition(readFileSync(filePath, "utf8"), filePath);
      this.installed.set(definition.name, definition);
      if (owner) this.providers.set(definition.name, owner);
      else this.providers.delete(definition.name);
      definitions.push(definition);
    }
    return definitions;
  }

  private merged(projectDefinitions: readonly AgentDefinition[]): AgentDefinition[] {
    const definitions = new Map(this.defaults);
    for (const definition of this.installed.values()) {
      definitions.set(definition.name, definition);
    }
    for (const definition of projectDefinitions) {
      definitions.set(definition.name, definition);
    }
    return [...definitions.values()];
  }
}

function parseDefinition(content: string, fileName: string): AgentDefinition {
  const match = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match?.[1] || !match[2]?.trim()) {
    throw new Error(
      `agent definition ${JSON.stringify(fileName)} requires YAML frontmatter and a prompt`,
    );
  }
  const metadata = parse(match[1]) as Record<string, unknown>;
  return agentDefinitionSchema.parse({
    ...metadata,
    systemPrompt: match[2].trim(),
  });
}
