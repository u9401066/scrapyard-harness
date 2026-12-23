import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type CommandResult, HARNESS_VERSION, type HookRunResult } from "@scrapyard/protocol";
import { parse } from "yaml";
import { z } from "zod";
import type { GitWorktreeBackend } from "./backends/git-worktree.js";
import type { CodeHygieneService } from "./code-hygiene/service.js";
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
    version: z.string().default(HARNESS_VERSION),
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
    private readonly hygiene?: CodeHygieneService,
  ) {}

  async inspect(worktreePath: string) {
    const { hooks } = await this.loadManifest(worktreePath);
    const phases: HookPhase[] = ["pre_tool_use", "post_tool_use", "on_stop"];
    return phases.flatMap((phase) => [
      ...(this.hygiene
        ? [{ phase, matcher: phase === "on_stop" ? "on_stop" : "apply_patch", builtIn: true }]
        : []),
      ...hooks[phase].map(({ matcher }) => ({ phase, matcher, builtIn: false })),
    ]);
  }

  async run(
    worktreePath: string,
    phase: HookPhase,
    toolName: string,
    payload: Record<string, unknown>,
  ): Promise<HookRunResult[]> {
    const manifest = await this.loadManifest(worktreePath);
    const results: HookRunResult[] = [];
    const callId = typeof payload.toolCallId === "string" ? payload.toolCallId : undefined;
    if (this.hygiene && phase === "pre_tool_use" && toolName === "apply_patch" && callId) {
      const patch = typeof payload.patch === "string" ? payload.patch : "";
      await this.hygiene.capture(worktreePath, callId, patchTargetFiles(patch));
    }
    if (this.hygiene && phase === "post_tool_use" && toolName === "apply_patch") {
      try {
        const action = (await this.hygiene.autoFixOnPatch(worktreePath))
          ? "fix_modified"
          : "check_only";
        results.push(
          await this.runHygieneHook(
            this.hygiene,
            worktreePath,
            { action, includeUnsafeFixes: false },
            callId,
          ),
        );
      } finally {
        if (callId) {
          this.hygiene.forget(callId);
        }
      }
    }
    for (const spec of manifest.hooks[phase]) {
      const matched = spec.matcher === "*" || spec.matcher === toolName;
      if (!matched) {
        results.push({ command: spec.command, matched: false, result: null });
        continue;
      }
      const argv = parseCommand(spec.command);
      // Detached worktrees have no node_modules. Resolve our runtime even
      // when the server was launched directly without npm's PATH setup.
      if (argv[0] === "tsx")
        argv.splice(0, 1, process.execPath, fileURLToPath(import.meta.resolve("tsx/cli")));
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
    if (this.hygiene && phase === "on_stop") {
      results.push(
        await this.runHygieneHook(this.hygiene, worktreePath, {
          action: "check_only",
          includeUnsafeFixes: false,
        }),
      );
    }
    return results;
  }

  private async runHygieneHook(
    hygiene: CodeHygieneService,
    worktreePath: string,
    input: { action: "fix_modified" | "check_only"; includeUnsafeFixes: boolean },
    baselineKey?: string,
  ): Promise<HookRunResult> {
    const result = await hygiene.run(worktreePath, input, baselineKey, "hook");
    const blocking = result.introducedIssues.filter((issue) => issue.severity === "error");
    const commandResult = {
      argv: ["hygiene", input.action],
      exitCode: result.timedOut || blocking.length > 0 || result.antiCheat.length > 0 ? 1 : 0,
      stdout: JSON.stringify({
        adapter: result.adapter,
        files: result.files,
        fixedFiles: result.fixedFiles,
        introducedIssues: result.introducedIssues.slice(0, 5),
        durationMs: result.durationMs,
        antiCheat: result.antiCheat,
      }),
      stderr: "",
      timedOut: result.timedOut,
    } satisfies CommandResult;
    if (commandResult.exitCode !== 0) {
      throw new HookError(`hygiene gate failed: ${commandResult.stdout}`);
    }
    return {
      command: `hygiene:${input.action}`,
      matched: true,
      result: commandResult,
    };
  }

  private async loadManifest(worktreePath: string): Promise<z.infer<typeof manifestSchema>> {
    const manifestPath = path.join(worktreePath, "scrapyard.manifest.yaml");
    let stats: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stats = await fs.lstat(manifestPath);
      if (!stats.isFile()) throw new HookError("Expected a regular hook manifest");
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

function patchTargetFiles(patch: string): string[] {
  const files = new Set<string>();
  for (const line of patch.split("\n")) {
    if (!line.startsWith("--- ") && !line.startsWith("+++ ")) {
      continue;
    }
    const raw = line.slice(4).split("\t", 1)[0]?.trim() ?? "";
    if (!raw || raw === "/dev/null" || raw === "dev/null") {
      continue;
    }
    const normalized = raw.startsWith("a/") || raw.startsWith("b/") ? raw.slice(2) : raw;
    if (normalized && !normalized.startsWith("/") && !normalized.includes("..")) {
      files.add(normalized);
    }
  }
  return [...files];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
