import { promises as fs } from "node:fs";
import path from "node:path";
import type { HookRunResult } from "@scrapyard/protocol";
import { parse } from "yaml";
import { z } from "zod";
import type { GitWorktreeBackend } from "./backends/git-worktree.js";
import { HookError } from "./errors.js";
import { canonicalJson } from "./store/event-store.js";

const hookSpecSchema = z
  .object({
    matcher: z.string().default("*"),
    command: z.string().trim().min(1).max(2_000),
  })
  .strict();

const manifestSchema = z
  .object({
    version: z.string().default("0.3.0"),
    hooks: z
      .object({
        pre_tool_use: z.array(hookSpecSchema).default([]),
        post_tool_use: z.array(hookSpecSchema).default([]),
        on_stop: z.array(hookSpecSchema).default([]),
      })
      .default({
        pre_tool_use: [],
        post_tool_use: [],
        on_stop: [],
      }),
  })
  .passthrough();

export type HookPhase = "pre_tool_use" | "post_tool_use" | "on_stop";

export class HookRunner {
  constructor(
    private readonly backend: GitWorktreeBackend,
    private readonly manifestMaxBytes: number,
  ) {}

  async run(
    worktreePath: string,
    phase: HookPhase,
    toolName: string,
    payload: Record<string, unknown>,
  ): Promise<HookRunResult[]> {
    const manifest = await this.loadManifest(worktreePath);
    const results: HookRunResult[] = [];
    for (const spec of manifest.hooks[phase]) {
      const matched = spec.matcher === "*" || spec.matcher === toolName;
      if (!matched) {
        results.push({ command: spec.command, matched: false, result: null });
        continue;
      }
      const argv = parseCommand(spec.command);
      const result = await this.backend.runCommand(worktreePath, argv, {
        input: canonicalJson(payload),
        env: {
          SCRAPYARD_HOOK_PHASE: phase,
          SCRAPYARD_TOOL_NAME: toolName,
        },
      });
      if (result.timedOut || result.exitCode !== 0) {
        throw new HookError(
          `hook ${JSON.stringify(spec.command)} failed with exit code ${result.exitCode}: ${
            result.stderr.trim() || result.stdout.trim()
          }`,
        );
      }
      results.push({ command: spec.command, matched: true, result });
    }
    return results;
  }

  private async loadManifest(worktreePath: string): Promise<z.infer<typeof manifestSchema>> {
    const manifestPath = path.join(worktreePath, "scrapyard.manifest.yaml");
    let stats: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stats = await fs.stat(manifestPath);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return manifestSchema.parse({});
      }
      throw error;
    }
    if (stats.size > this.manifestMaxBytes) {
      throw new HookError(`manifest is ${stats.size} bytes; maximum is ${this.manifestMaxBytes}`);
    }
    try {
      const raw = parse(await fs.readFile(manifestPath, "utf8"));
      return manifestSchema.parse(raw ?? {});
    } catch (error) {
      throw new HookError(`invalid scrapyard.manifest.yaml: ${errorMessage(error)}`);
    }
  }
}

function parseCommand(command: string): string[] {
  const stripped = command.startsWith("exec:") ? command.slice("exec:".length) : command;
  const tokens = stripped.match(/"([^"\\]|\\.)*"|'([^'\\]|\\.)*'|[^\s"']+/g);
  if (!tokens?.length) {
    throw new HookError("hook command cannot be empty");
  }
  const argv = tokens.map((token) => {
    if (
      (token.startsWith('"') && token.endsWith('"')) ||
      (token.startsWith("'") && token.endsWith("'"))
    ) {
      return token.slice(1, -1);
    }
    return token;
  });
  if (argv.some((token) => [";", "&&", "||", "|", ">", ">>", "<"].includes(token))) {
    throw new HookError("shell operators are not allowed in hook commands");
  }
  return argv;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
