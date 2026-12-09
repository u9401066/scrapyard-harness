import { promises as fs } from "node:fs";
import path from "node:path";
import type { DshPlugin, PluginBus, ToolScope } from "@scrapyard/plugins";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import type { HookRunner } from "../hooks.js";
import type { SkillRuntime } from "../skills/runtime.js";
import type { EventStore } from "../store/event-store.js";

export type ExternalCapabilityProvider = {
  call(
    capability: "lsp" | "mcp",
    method: string,
    parameters: Record<string, unknown>,
    scope: ToolScope,
  ): Promise<unknown>;
};

export class CapabilityRouter implements ExternalCapabilityProvider {
  private readonly providers = new Map<"lsp" | "mcp", ExternalCapabilityProvider>();

  setProvider(capability: "lsp" | "mcp", provider: ExternalCapabilityProvider): void {
    this.providers.set(capability, provider);
  }

  async call(
    capability: "lsp" | "mcp",
    method: string,
    parameters: Record<string, unknown>,
    scope: ToolScope,
  ): Promise<unknown> {
    const provider = this.providers.get(capability);
    if (!provider) {
      throw new Error(`no ${capability.toUpperCase()} capability node is attached`);
    }
    return provider.call(capability, method, parameters, scope);
  }
}

function objectSchema(
  properties: Record<string, Record<string, unknown>>,
  required: string[] = [],
): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required,
    properties,
  };
}

export function registerCorePlugins(
  bus: PluginBus,
  backend: GitWorktreeBackend,
  store: EventStore,
  hookRunner: HookRunner,
  skills: SkillRuntime,
  capabilityProvider?: ExternalCapabilityProvider,
): void {
  bus.register(filesystemPlugin(store));
  bus.register(searchPlugin(backend, store));
  bus.register(gitPlugin(backend, store));
  bus.register(shellPlugin(backend, hookRunner, store));
  bus.register(externalPlugin("lsp", capabilityProvider));
  bus.register(externalPlugin("mcp", capabilityProvider));
  bus.register(skillPlugin(skills, store));
}

function filesystemPlugin(store: EventStore): DshPlugin {
  return {
    name: "scrapyard.filesystem",
    version: "0.3.0",
    tools: [
      {
        name: "filesystem.read_file",
        implementation: "scrapyard.filesystem.read_file",
        group: "filesystem",
        description: "Read one UTF-8 file inside the isolated session worktree",
        readOnly: true,
        inputSchema: objectSchema(
          {
            path: { type: "string", minLength: 1 },
          },
          ["path"],
        ),
        execute: async (arguments_, scope) => {
          const worktreePath = scopeWorktree(store, scope);
          const relativePath = requiredString(arguments_, "path");
          if (isSensitivePath(relativePath)) {
            throw new Error(
              `sensitive path ${JSON.stringify(relativePath)} is not readable by agents`,
            );
          }
          const filePath = await safeWorktreePath(worktreePath, relativePath);
          const stats = await fs.stat(filePath);
          if (!stats.isFile()) {
            throw new Error(`path ${JSON.stringify(relativePath)} is not a file`);
          }
          if (stats.size > 262_144) {
            throw new Error(`file ${JSON.stringify(relativePath)} exceeds 256 KiB`);
          }
          return fs.readFile(filePath, "utf8");
        },
      },
    ],
  };
}

function searchPlugin(backend: GitWorktreeBackend, store: EventStore): DshPlugin {
  return {
    name: "scrapyard.search",
    version: "0.3.0",
    tools: [
      {
        name: "search.literal",
        implementation: "scrapyard.search.literal",
        group: "search",
        description: "Search bounded tracked text files for a literal query",
        readOnly: true,
        inputSchema: objectSchema(
          {
            query: { type: "string", minLength: 1 },
            limit: { type: "integer", minimum: 1, maximum: 200 },
          },
          ["query"],
        ),
        execute: async (arguments_, scope) => {
          const query = requiredString(arguments_, "query");
          const limit = Math.max(1, Math.min(200, Number(arguments_.limit ?? 50)));
          const result = await literalSearch(backend, scopeWorktree(store, scope), query, limit);
          return result;
        },
      },
    ],
  };
}

function gitPlugin(backend: GitWorktreeBackend, store: EventStore): DshPlugin {
  return {
    name: "scrapyard.git",
    version: "0.3.0",
    tools: [
      {
        name: "git.status",
        implementation: "scrapyard.git.status",
        group: "git",
        description: "Return porcelain status for the isolated worktree",
        readOnly: true,
        inputSchema: objectSchema({}),
        execute: async (_arguments, scope) => {
          const result = await backend.runCommand(scopeWorktree(store, scope), [
            "git",
            "status",
            "--short",
          ]);
          requireCommandSuccess(result.exitCode, result.stderr);
          return result.stdout;
        },
      },
      {
        name: "git.diff",
        implementation: "scrapyard.git.diff",
        group: "git",
        description: "Return the current tracked diff",
        readOnly: true,
        inputSchema: objectSchema({}),
        execute: async (_arguments, scope) => {
          const result = await backend.runCommand(scopeWorktree(store, scope), [
            "git",
            "diff",
            "--binary",
          ]);
          requireCommandSuccess(result.exitCode, result.stderr);
          return result.stdout;
        },
      },
    ],
  };
}

function shellPlugin(
  backend: GitWorktreeBackend,
  hookRunner: HookRunner,
  store: EventStore,
): DshPlugin {
  return {
    name: "scrapyard.shell",
    version: "0.3.0",
    tools: [
      {
        name: "shell.verify",
        implementation: "scrapyard.shell.verify",
        group: "shell",
        description: "Run repository-declared OnStop verification hooks",
        readOnly: false,
        roles: ["coder", "verifier"],
        inputSchema: objectSchema({}),
        execute: async (_arguments, scope) => {
          const worktreePath = scopeWorktree(store, scope);
          const results = await hookRunner.run(worktreePath, "on_stop", "on_stop", {
            sessionId: scope.sessionId,
            agentRunId: scope.agentRunId,
          });
          const gitStatus = await backend.runCommand(worktreePath, ["git", "status", "--short"]);
          return { hooks: results, status: gitStatus.stdout };
        },
      },
    ],
  };
}

function skillPlugin(skills: SkillRuntime, store: EventStore): DshPlugin {
  return {
    name: "scrapyard.skills",
    version: "0.3.0",
    tools: [
      {
        name: "skills.activate",
        implementation: "scrapyard.skills.activate",
        group: "search",
        description: "Load one installed Agent Skill body by its catalog name",
        readOnly: true,
        inputSchema: objectSchema(
          {
            name: { type: "string", minLength: 1, maxLength: 64 },
          },
          ["name"],
        ),
        execute: async (arguments_, scope) => {
          const name = requiredString(arguments_, "name");
          const run = store.getAgentRun(scope.agentRunId);
          return skills.activate(name, run.worktreePath ?? undefined);
        },
      },
    ],
  };
}

function externalPlugin(group: "lsp" | "mcp", provider?: ExternalCapabilityProvider): DshPlugin {
  return {
    name: `scrapyard.${group}`,
    version: "0.3.0",
    tools: [
      {
        name: `${group}.call`,
        implementation: `scrapyard.${group}.call`,
        group,
        description: `Invoke a reverse-RPC ${group.toUpperCase()} capability`,
        readOnly: group === "lsp",
        inputSchema: objectSchema(
          {
            method: { type: "string", minLength: 1 },
            parameters: { type: "object", additionalProperties: true },
          },
          ["method"],
        ),
        execute: async (arguments_, scope) => {
          if (!provider) {
            throw new Error(`no ${group.toUpperCase()} capability node is attached`);
          }

          const method = requiredString(arguments_, "method");
          const parameters =
            arguments_.parameters &&
            typeof arguments_.parameters === "object" &&
            !Array.isArray(arguments_.parameters)
              ? (arguments_.parameters as Record<string, unknown>)
              : {};
          return provider.call(group, method, parameters, scope);
        },
      },
    ],
  };
}

async function safeWorktreePath(worktreePath: string, relativePath: string): Promise<string> {
  if (
    relativePath.includes("\\") ||
    path.posix.isAbsolute(relativePath) ||
    path.posix.normalize(relativePath).startsWith("../")
  ) {
    throw new Error("path must stay inside the worktree");
  }
  const root = await fs.realpath(worktreePath);
  const resolved = await fs.realpath(path.resolve(worktreePath, relativePath));
  const relative = path.relative(root, resolved);
  if (relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("path escapes the worktree");
  }
  return resolved;
}

function scopeWorktree(store: EventStore, scope: ToolScope): string {
  const run = store.getAgentRun(scope.agentRunId);
  if (!run.worktreePath) {
    throw new Error(`agent run ${JSON.stringify(scope.agentRunId)} has no worktree`);
  }
  return run.worktreePath;
}

async function literalSearch(
  backend: GitWorktreeBackend,
  worktreePath: string,
  query: string,
  limit: number,
): Promise<{ path: string; line: number; text: string }[]> {
  const matches: { path: string; line: number; text: string }[] = [];
  const tracked = await backend.runCommand(worktreePath, ["git", "ls-files", "-z"]);
  if (tracked.exitCode !== 0) {
    throw new Error(tracked.stderr);
  }
  const files = tracked.stdout.split("\0").filter(Boolean).slice(0, 5_000);
  for (const relativePath of files) {
    if (matches.length >= limit) {
      break;
    }
    if (isSensitivePath(relativePath)) {
      continue;
    }
    const candidatePath = path.resolve(worktreePath, relativePath);
    const stats = await fs.lstat(candidatePath);
    if (!stats.isFile() || stats.size > 262_144) {
      continue;
    }
    const fullPath = await safeWorktreePath(worktreePath, relativePath);
    const text = await fs.readFile(fullPath, "utf8").catch(() => "");
    if (!text || text.includes("\0")) {
      continue;
    }
    text.split("\n").forEach((line, index) => {
      if (matches.length < limit && line.includes(query)) {
        matches.push({
          path: relativePath,
          line: index + 1,
          text: line.slice(0, 500),
        });
      }
    });
  }
  return matches;
}

function requiredString(arguments_: Record<string, unknown>, key: string): string {
  const value = arguments_[key];
  if (typeof value !== "string" || !value) {
    throw new Error(`argument ${JSON.stringify(key)} must be a non-empty string`);
  }

  return value;
}

function isSensitivePath(relativePath: string): boolean {
  const normalized = path.posix.normalize(relativePath);
  const parts = normalized.split("/");
  const name = parts.at(-1) ?? "";
  return (
    parts.some((part) => [".git", ".ssh", ".aws", ".gnupg"].includes(part)) ||
    [".env", ".npmrc", ".pypirc", "credentials.json"].includes(name) ||
    name.startsWith(".env.")
  );
}

function requireCommandSuccess(exitCode: number, stderr: string): void {
  if (exitCode !== 0) {
    throw new Error(stderr || `command failed with exit code ${exitCode}`);
  }
}
