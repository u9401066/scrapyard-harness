import { promises as fs } from "node:fs";
import path from "node:path";
import type { DshPlugin, PluginBus, ToolScope } from "@scrapyard/plugins";
import { listDirInputSchema, moveFileInputSchema, readFileInputSchema } from "@scrapyard/protocol";
import fg from "fast-glob";
import { z } from "zod";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import { readEvidence, scheduleEvidenceExpiry } from "../context/evidence.js";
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
  scheduleEvidenceExpiry(store.database);
  bus.register(filesystemPlugin(backend, store));
  bus.register(searchPlugin(backend, store));
  bus.register(gitPlugin(backend, store));
  bus.register(shellPlugin(backend, hookRunner, store));
  bus.register(externalPlugin("lsp", capabilityProvider));
  bus.register(externalPlugin("mcp", capabilityProvider));
  bus.register(skillPlugin(skills, store));
}

function filesystemPlugin(backend: GitWorktreeBackend, store: EventStore): DshPlugin {
  return {
    name: "scrapyard.filesystem",
    version: "0.10.0",
    tools: [
      {
        name: "filesystem.read_file",
        implementation: "scrapyard.filesystem.read_file",
        group: "filesystem",
        description:
          "Read a worktree UTF-8 file using startLine/endLine, or revisit an evidence:// reference from this run using offset/limit or a literal query. Search evidence://index by literal query for matching URIs and offsets. Continue at nextOffset.",
        readOnly: true,
        inputSchema: z.toJSONSchema(readFileInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) => {
          const input = readFileInputSchema.parse(arguments_);
          if (/(?:^|[\\/])evidence:/i.test(input.path)) return readEvidence(store, scope, input);
          if (input.query !== undefined || input.offset !== undefined || input.limit !== undefined)
            throw new Error("query, offset and limit are for evidence:// reads only");
          const worktreePath = scopeWorktree(store, scope);
          if (isSensitivePath(input.path)) {
            throw new Error(
              `sensitive path ${JSON.stringify(input.path)} is not readable by agents`,
            );
          }
          const filePath = await safeWorktreePath(worktreePath, input.path);
          const stats = await fs.stat(filePath);
          if (!stats.isFile()) {
            throw new Error(`path ${JSON.stringify(input.path)} is not a file`);
          }
          const isPaginated = input.startLine !== undefined || input.endLine !== undefined;
          const maxBytes = isPaginated ? 4 * 1024 * 1024 : 262_144;
          if (stats.size > maxBytes) {
            throw new Error(
              `file ${JSON.stringify(input.path)} exceeds ${Math.round(maxBytes / 1024)} KiB; pass startLine/endLine to paginate`,
            );
          }
          const content = await fs.readFile(filePath, "utf8");
          if (content.includes("\0")) {
            throw new Error(`file ${JSON.stringify(input.path)} appears to be binary`);
          }
          if (!isPaginated && !input.withLineNumbers) {
            return content;
          }
          const lines = content.split("\n");
          const start = Math.max(1, Math.min(lines.length, input.startLine ?? 1));
          const end = Math.max(
            start,
            Math.min(lines.length, input.endLine ?? Math.min(lines.length, start + 199)),
          );
          const numbered = lines
            .slice(start - 1, end)
            .map((line, index) => `${String(start + index).padStart(5, " ")} | ${line}`)
            .join("\n");
          return {
            path: input.path,
            startLine: start,
            endLine: end,
            totalLines: lines.length,
            truncated: end < lines.length,
            content:
              input.withLineNumbers === false ? lines.slice(start - 1, end).join("\n") : numbered,
          };
        },
      },
      {
        name: "filesystem.list_dir",
        implementation: "scrapyard.filesystem.list_dir",
        group: "filesystem",
        description:
          "List files and directories inside the isolated worktree with optional glob filter and depth limit",
        readOnly: true,
        inputSchema: z.toJSONSchema(listDirInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) => {
          const worktreePath = scopeWorktree(store, scope);
          const input = listDirInputSchema.parse(arguments_);
          if (input.path !== "." && isSensitivePath(input.path)) {
            throw new Error(
              `sensitive path ${JSON.stringify(input.path)} is not readable by agents`,
            );
          }
          const baseDir =
            input.path === "." ? worktreePath : await safeWorktreePath(worktreePath, input.path);
          const pattern = input.glob ?? "**/*";
          const matches = await fg(pattern, {
            cwd: baseDir,
            deep: input.maxDepth,
            onlyFiles: false,
            markDirectories: true,
            dot: false,
            ignore: [".git/**", "node_modules/**", "dist/**", "**/.env", "**/.env.*"],
          });
          const filtered = matches.filter((entry) => !isSensitivePath(entry)).sort();
          const truncated = filtered.length > input.maxEntries;
          return {
            path: input.path,
            entries: filtered.slice(0, input.maxEntries),
            total: filtered.length,
            truncated,
          };
        },
      },
      {
        name: "filesystem.move",
        implementation: "scrapyard.filesystem.move",
        group: "filesystem",
        description:
          "Atomically move or rename one file inside the isolated worktree in ACT mode with a Shadow Git checkpoint",
        readOnly: false,
        roles: ["coder"],
        inputSchema: z.toJSONSchema(moveFileInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) => {
          const session = store.getSession(scope.sessionId);
          if (session.workflowMode !== "ACT") {
            throw new Error("filesystem.move requires ACT mode");
          }
          const worktreePath = scopeWorktree(store, scope);
          const input = moveFileInputSchema.parse(arguments_);
          if (isSensitivePath(input.from) || isSensitivePath(input.to)) {
            throw new Error("filesystem.move cannot touch sensitive paths");
          }
          const sourcePath = await safeWorktreePath(worktreePath, input.from);
          const targetPath = await safeNewWorktreePath(worktreePath, input.to);
          const before = store.saveCheckpoint(
            await backend.createCheckpoint(worktreePath, session.id, `before-move:${input.from}`),
            scope.agentRunId,
          );
          await fs.mkdir(path.dirname(targetPath), { recursive: true });
          const gitMv = await backend.runCommand(worktreePath, [
            "git",
            "mv",
            "--",
            input.from,
            input.to,
          ]);
          if (gitMv.exitCode !== 0) {
            await fs.rename(sourcePath, targetPath);
          }
          const after = store.saveCheckpoint(
            await backend.createCheckpoint(worktreePath, session.id, `after-move:${input.to}`),
            scope.agentRunId,
          );
          return {
            from: input.from,
            to: input.to,
            beforeCheckpointSha: before.sha,
            afterCheckpointSha: after.sha,
          };
        },
      },
    ],
  };
}

function searchPlugin(backend: GitWorktreeBackend, store: EventStore): DshPlugin {
  return {
    name: "scrapyard.search",
    version: "0.10.0",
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
    version: "0.10.0",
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
    version: "0.10.0",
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
    version: "0.10.0",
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
    version: "0.10.0",
    tools: [
      {
        name: `${group}.call`,
        implementation: `scrapyard.${group}.call`,
        group,
        description: `Invoke a reverse-RPC ${group.toUpperCase()} capability`,
        readOnly: group === "lsp",
        ...(group === "mcp" ? { roles: ["coder", "custom"] as const } : {}),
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
      ...(group === "mcp"
        ? [
            {
              name: "mcp.search_tools",
              implementation: "scrapyard.mcp.search_tools",
              group: "mcp" as const,
              description:
                "BM25 search across installed MCP servers (e.g. nsforge-mcp, asset-aware-mcp, pubmed-search) to fetch only Top-K matching tool names and input schemas without bloating context",
              readOnly: true,
              inputSchema: objectSchema(
                {
                  query: { type: "string", minLength: 1, maxLength: 300 },
                  server: { type: "string", minLength: 1, maxLength: 100 },
                  limit: { type: "integer", minimum: 1, maximum: 15 },
                },
                ["query"],
              ),
              execute: async (arguments_: Record<string, unknown>, scope: ToolScope) => {
                if (!provider) {
                  throw new Error("no MCP capability node is attached");
                }
                const query = requiredString(arguments_, "query");
                const server =
                  typeof arguments_.server === "string" && arguments_.server.trim()
                    ? arguments_.server.trim()
                    : undefined;
                const limit = typeof arguments_.limit === "number" ? arguments_.limit : 5;
                return provider.call(
                  "mcp",
                  "__search_tools__",
                  { query, ...(server ? { server } : {}), limit },
                  scope,
                );
              },
            },
          ]
        : []),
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
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("path escapes the worktree");
  }
  if (isSensitivePath(relative.split(path.sep).join("/")))
    throw new Error("Resolved sensitive path is not readable by agents");
  return resolved;
}

async function safeNewWorktreePath(worktreePath: string, relativePath: string): Promise<string> {
  if (
    !relativePath ||
    relativePath.includes("\\") ||
    path.posix.isAbsolute(relativePath) ||
    path.posix.normalize(relativePath).startsWith("../")
  ) {
    throw new Error("path must stay inside the worktree");
  }
  const root = await fs.realpath(worktreePath);
  const candidate = path.resolve(root, relativePath);
  let parent = path.dirname(candidate);
  while (
    !(await fs
      .stat(parent)
      .then((stat) => stat.isDirectory())
      .catch(() => false))
  ) {
    const next = path.dirname(parent);
    if (next === parent) {
      throw new Error("path escapes the worktree");
    }
    parent = next;
  }
  const realParent = await fs.realpath(parent);
  const relativeParent = path.relative(root, realParent);
  if (
    relativeParent === ".." ||
    relativeParent.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeParent)
  ) {
    throw new Error("path escapes the worktree");
  }
  return candidate;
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
