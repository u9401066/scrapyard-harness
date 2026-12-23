import { promises as fs } from "node:fs";
import path from "node:path";
import type { CodeHygieneInput, CommandResult } from "@scrapyard/protocol";
import { execa } from "execa";
import { parse } from "yaml";
import { z } from "zod";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import { isScriptFile } from "../code-search/script-files.js";

export type HygieneIssue = {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning" | "info";
  rule: string;
  message: string;
};

export type HygieneResult = {
  adapter: "biome" | "eslint-prettier" | "ruff" | "rustfmt-clippy" | "none";
  adapters?: ("biome" | "eslint-prettier" | "ruff" | "rustfmt-clippy")[];
  action: CodeHygieneInput["action"];
  files: string[];
  fixedFiles: string[];
  issues: HygieneIssue[];
  introducedIssues: HygieneIssue[];
  antiCheat: string[];
  timedOut: boolean;
  durationMs: number;
};

type Adapter = {
  name: HygieneResult["adapter"];
  matches: (file: string) => boolean;
  fix: (files: string[], unsafe: boolean) => Promise<CommandResult>;
  check: (files: string[]) => Promise<HygieneIssue[]>;
};

function supportsJavaScriptAdapter(file: string) {
  return isScriptFile(file) || [".json", ".jsonc", ".css"].includes(path.extname(file));
}

const hygieneConfigSchema = z
  .object({
    code_hygiene: z
      .object({
        enabled: z.boolean().default(true),
        auto_fix_on_patch: z.boolean().default(true),
        timeout_ms: z.number().int().positive().default(3_000),
      })
      .default({
        enabled: true,
        auto_fix_on_patch: true,
        timeout_ms: 3_000,
      }),
  })
  .passthrough();

export class CodeHygieneService {
  private readonly baselines = new Map<string, Set<string>>();

  constructor(
    private readonly backend: GitWorktreeBackend,
    private readonly timeoutMs = 3_000,
  ) {}

  async capture(
    worktreePath: string,
    key: string,
    targetFiles: readonly string[] = [],
  ): Promise<void> {
    const config = await this.config(worktreePath);
    const modified = await this.modifiedFiles(worktreePath);
    const files = [...new Set([...modified, ...targetFiles])].sort();
    const existingFiles: string[] = [];
    for (const file of files) {
      if (await fileExists(path.join(worktreePath, file))) {
        existingFiles.push(file);
      }
    }
    const adapters = await this.detect(worktreePath, existingFiles, config.timeoutMs, true);
    const issues = (
      await Promise.all(
        adapters.map((adapter) => adapter.check(existingFiles.filter(adapter.matches))),
      )
    ).flat();
    this.baselines.set(key, new Set(issues.map((issue) => issueKey(issue))));
  }

  forget(key: string): void {
    this.baselines.delete(key);
  }

  async run(
    worktreePath: string,
    input: CodeHygieneInput,
    baselineKey?: string,
    source: "tool" | "hook" = "tool",
  ): Promise<HygieneResult> {
    const config = await this.config(worktreePath);
    if (!config.enabled) {
      return disabledResult(input.action);
    }
    const started = performance.now();
    const files = await this.modifiedFiles(worktreePath, input.scope);
    const adapters = await this.detect(worktreePath, files, config.timeoutMs, source === "hook");
    let timedOut = false;
    let fixedFiles: string[] = [];
    if (input.action === "fix_modified" && files.length > 0) {
      for (const adapter of adapters) {
        const fixed = await adapter.fix(files.filter(adapter.matches), input.includeUnsafeFixes);
        timedOut ||= fixed.timedOut;
      }
      fixedFiles = await this.modifiedFiles(worktreePath, input.scope);
    }
    let issues = (
      await Promise.all(adapters.map((adapter) => adapter.check(files.filter(adapter.matches))))
    ).flat();
    if (timedOut) {
      issues = [
        {
          file: "",
          line: 0,
          column: 0,
          severity: "error",
          rule: "hygiene-timeout",
          message: `hygiene exceeded ${config.timeoutMs} ms`,
        },
      ];
    }
    const baseline =
      baselineKey === undefined ? new Set<string>() : this.baselines.get(baselineKey);
    const introducedIssues =
      input.action === "fix_modified"
        ? issues.filter((issue) => !baseline?.has(issueKey(issue)))
        : issues;
    const antiCheat = await this.antiCheat(worktreePath);
    return {
      adapter:
        adapters.length === 0
          ? "none"
          : adapters.length === 1
            ? (adapters[0]?.name ?? "none")
            : (adapters[0]?.name ?? "none"),
      adapters: adapters
        .map((adapter) => adapter.name)
        .filter(
          (name): name is "biome" | "eslint-prettier" | "ruff" | "rustfmt-clippy" =>
            name !== "none",
        ),
      action: input.action,
      files,
      fixedFiles,
      issues,
      introducedIssues,
      antiCheat,
      timedOut,
      durationMs: Math.round(performance.now() - started),
    };
  }

  async autoFixOnPatch(worktreePath: string): Promise<boolean> {
    return (await this.config(worktreePath)).autoFixOnPatch;
  }

  async antiCheat(worktreePath: string): Promise<string[]> {
    const diff = await this.runTool(worktreePath, ["git", "diff", "--unified=0", "--"]);
    if (diff.exitCode !== 0) {
      throw new Error(diff.stderr || "could not inspect hygiene diff");
    }
    const additions = diff.stdout
      .split("\n")
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
      .map((line) => line.slice(1));
    const untracked = await this.runTool(worktreePath, [
      "git",
      "ls-files",
      "-o",
      "--exclude-standard",
    ]);
    for (const relative of untracked.stdout.split("\n").filter(Boolean)) {
      const stats = await fs.lstat(path.join(worktreePath, relative)).catch(() => null);
      if (!stats?.isFile() || stats.isSymbolicLink()) {
        continue;
      }
      additions.push(
        ...(await fs.readFile(path.join(worktreePath, relative), "utf8").catch(() => "")).split(
          "\n",
        ),
      );
    }
    const commentPatterns = [
      /(?:\/\/|\/\*)\s*@ts-ignore\b/,
      /(?:\/\/|\/\*)\s*@ts-nocheck\b/,
      /(?:\/\/|\/\*)\s*@ts-expect-error\b/,
      /(?:\/\/|\/\*)\s*eslint-disable(?:-next-line|-line)?\b/,
      /(?:\/\/|\/\*)\s*biome-ignore\b/,
      /(?:^|\s)#\s*noqa\b/,
      /(?:^|\s)#\s*type:\s*ignore\b/,
    ];
    const violations = new Set<string>();
    additions.forEach((line, index) => {
      for (const pattern of commentPatterns) {
        if (pattern.test(line)) {
          violations.add(`added suppression at diff line ${index + 1}: ${line.trim()}`);
        }
      }
    });
    return [...violations];
  }

  async checkSuppressedCommit(command: string, args: readonly string[]): Promise<void> {
    if (
      command === "git" &&
      args.includes("commit") &&
      args.some((argument) => argument === "--no-verify" || argument === "-n")
    ) {
      throw new Error("git commit --no-verify is blocked by code-hygiene policy");
    }
  }

  private async detect(
    worktreePath: string,
    targetFiles: readonly string[],
    timeoutMs: number,
    automatic: boolean,
  ): Promise<Adapter[]> {
    const files = targetFiles;
    let javascriptAdapter: Adapter | null = null;
    const javascript = files.some(supportsJavaScriptAdapter);
    if (javascript) {
      const biome = await this.toolPath(worktreePath, "biome");
      if (biome) {
        const adapter = this.biomeAdapter(worktreePath, biome, timeoutMs, automatic);
        javascriptAdapter = adapter;
      } else {
        const eslint = await this.toolPath(worktreePath, "eslint");
        const prettier = await this.toolPath(worktreePath, "prettier");
        if (eslint || prettier) {
          javascriptAdapter = this.eslintPrettierAdapter(worktreePath, eslint, prettier, timeoutMs);
        }
      }
    }
    const adapters: Adapter[] = [];
    if (javascriptAdapter) {
      adapters.push(javascriptAdapter);
    }
    if (files.some((file) => file.endsWith(".py"))) {
      const ruff = await this.toolPath(worktreePath, "ruff");
      if (ruff) {
        adapters.push(this.ruffAdapter(worktreePath, ruff, timeoutMs));
      }
    }
    if (files.some((file) => file.endsWith(".rs"))) {
      const rustfmt = await this.toolPath(worktreePath, "rustfmt");
      if (rustfmt) {
        adapters.push(this.rustAdapter(worktreePath, rustfmt, timeoutMs));
      }
    }
    return adapters;
  }

  private async modifiedFiles(worktreePath: string, scope?: string): Promise<string[]> {
    const result = await this.runTool(worktreePath, [
      "git",
      "ls-files",
      "-m",
      "-o",
      "--exclude-standard",
    ]);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr || "could not list modified files");
    }
    const files = result.stdout.split("\n").filter(Boolean).sort();
    if (!scope) {
      return files;
    }
    return files.filter(
      (file) => file === scope || file.startsWith(`${scope.replace(/\/$/, "")}/`),
    );
  }

  private biomeAdapter(
    worktreePath: string,
    executable: string,
    timeoutMs: number,
    automatic: boolean,
  ): Adapter {
    // An inherited Harness installation supplies a linter, but its default
    // formatting is not the target project's style. Honor a project-local
    // installation and all applicable Biome config files, including nested ones.
    const configured = new Map<string, boolean>();
    async function checkStyle(dir: string): Promise<boolean> {
      if (!automatic || executable === path.join(worktreePath, "node_modules", ".bin", "biome"))
        return true;
      const known = configured.get(dir);
      if (known !== undefined) return known;
      if (path.isAbsolute(dir) || dir === "..") throw Error("Invalid project path");
      const enabled =
        (await fileExists(path.join(worktreePath, dir, "biome.json"))) ||
        (await fileExists(path.join(worktreePath, dir, "biome.jsonc"))) ||
        (dir !== "." && (await checkStyle(path.dirname(dir))));
      configured.set(dir, enabled);
      return enabled;
    }
    async function group(files: string[]) {
      const check: string[] = [],
        lint: string[] = [];
      for (const file of files) ((await checkStyle(path.dirname(file))) ? check : lint).push(file);
      return [
        { mode: "check", files: check },
        { mode: "lint", files: lint },
      ].filter((job) => job.files.length > 0);
    }
    const run = async (files: string[], mode: string, write: boolean): Promise<CommandResult> =>
      this.runTool(
        worktreePath,
        [
          executable,
          mode,
          ...(write ? ["--write"] : []),
          "--reporter=json",
          "--diagnostic-level=error",
          "--no-errors-on-unmatched",
          ...files,
        ],
        timeoutMs,
      );
    return {
      name: "biome",
      matches: supportsJavaScriptAdapter,
      fix: async (files) => {
        const jobs = await group(files);
        let result: CommandResult | undefined;
        for (const job of jobs) {
          result = await run(job.files, job.mode, true);
          if (result.timedOut) return result;
        }
        if (!result) throw Error("No files for Biome");
        return result;
      },
      check: async (files) => {
        if (files.length === 0) {
          return [];
        }
        const issues: HygieneIssue[] = [];
        for (const job of await group(files)) {
          const result = await run(job.files, job.mode, false);
          issues.push(...parseBiomeIssues(result.stdout, result.stderr));
        }
        return issues;
      },
    };
  }

  private eslintPrettierAdapter(
    worktreePath: string,
    eslintPath: string | null,
    prettierPath: string | null,
    timeoutMs: number,
  ): Adapter {
    return {
      name: "eslint-prettier",
      matches: supportsJavaScriptAdapter,
      fix: async (files) => {
        if (eslintPath) {
          await this.runTool(worktreePath, [eslintPath, "--fix", ...files], timeoutMs);
        }
        if (prettierPath) {
          await this.runTool(worktreePath, [prettierPath, "--write", ...files], timeoutMs);
        }
        return {
          argv: [eslintPath ?? prettierPath ?? "eslint"],
          exitCode: 0,
          stdout: "",
          stderr: "",
          timedOut: false,
        };
      },
      check: async (files) => {
        if (!eslintPath || files.length === 0) {
          return [];
        }
        const result = await this.runTool(
          worktreePath,
          [eslintPath, "--format", "json", ...files],
          timeoutMs,
        );
        return parseEslintIssues(result.stdout);
      },
    };
  }

  private ruffAdapter(worktreePath: string, executable: string, timeoutMs: number): Adapter {
    return {
      name: "ruff",
      matches: (file) => file.endsWith(".py"),
      fix: async (files) => {
        const check = await this.runTool(
          worktreePath,
          [executable, "check", "--fix", "--output-format=json", ...files],
          timeoutMs,
        );
        const format = await this.runTool(
          worktreePath,
          [executable, "format", ...files],
          timeoutMs,
        );
        return {
          ...check,
          exitCode: check.exitCode === 0 ? format.exitCode : check.exitCode,
          stdout: `${check.stdout}\n${format.stdout}`,
          stderr: `${check.stderr}\n${format.stderr}`,
          timedOut: check.timedOut || format.timedOut,
        };
      },
      check: async (files) => {
        if (files.length === 0) {
          return [];
        }
        const result = await this.runTool(
          worktreePath,
          [executable, "check", "--output-format=json", ...files],
          timeoutMs,
        );
        return parseRuffIssues(result.stdout);
      },
    };
  }

  private rustAdapter(worktreePath: string, rustfmt: string, timeoutMs: number): Adapter {
    return {
      name: "rustfmt-clippy",
      matches: (file) => file.endsWith(".rs"),
      fix: async (files) => {
        return this.runTool(worktreePath, [rustfmt, ...files], timeoutMs);
      },
      check: async (files) => {
        if (files.length === 0) {
          return [];
        }
        const result = await this.runTool(worktreePath, [rustfmt, "--check", ...files], timeoutMs);
        return result.exitCode === 0
          ? []
          : [
              {
                file: "",
                line: 0,
                column: 0,
                severity: "error" as const,
                rule: "rustfmt",
                message: result.stderr || result.stdout,
              },
            ];
      },
    };
  }

  private async toolPath(worktreePath: string, executable: string): Promise<string | null> {
    const local = path.join(worktreePath, "node_modules", ".bin", executable);
    const harness = path.join(process.cwd(), "node_modules", ".bin", executable);
    for (const candidate of [local, harness]) {
      if (await fileExists(candidate)) {
        return candidate;
      }
    }
    const found = await execa("which", [executable], { reject: false });
    return found.exitCode === 0 ? found.stdout.trim() : null;
  }

  private async runTool(
    worktreePath: string,
    argv: string[],
    timeoutMs = this.timeoutMs,
  ): Promise<CommandResult> {
    return this.backend.runCommand(worktreePath, argv, {
      timeoutSeconds: timeoutMs / 1_000,
    });
  }

  private async config(worktreePath: string): Promise<{
    enabled: boolean;
    autoFixOnPatch: boolean;
    timeoutMs: number;
  }> {
    try {
      const content = await fs.readFile(path.join(worktreePath, "scrapyard.manifest.yaml"), "utf8");
      const parsed = hygieneConfigSchema.parse(parse(content) ?? {});
      return {
        enabled: parsed.code_hygiene.enabled,
        autoFixOnPatch: parsed.code_hygiene.auto_fix_on_patch,
        timeoutMs: parsed.code_hygiene.timeout_ms,
      };
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return { enabled: true, autoFixOnPatch: true, timeoutMs: this.timeoutMs };
      }
      throw error;
    }
  }
}

function disabledResult(action: CodeHygieneInput["action"]): HygieneResult {
  return {
    adapter: "none",
    action,
    files: [],
    fixedFiles: [],
    issues: [],
    introducedIssues: [],
    antiCheat: [],
    timedOut: false,
    durationMs: 0,
  };
}

function parseBiomeIssues(stdout: string, stderr: string): HygieneIssue[] {
  try {
    const parsed = JSON.parse(stdout) as {
      diagnostics?: {
        severity?: string;
        message?: string;
        category?: string;
        location?: {
          path?: string;
          start?: { line?: number; column?: number };
        };
      }[];
    };
    return (parsed.diagnostics ?? []).map((diagnostic) => ({
      file: diagnostic.location?.path ?? "",
      line: diagnostic.location?.start?.line ?? 0,
      column: diagnostic.location?.start?.column ?? 0,
      severity: normalizeSeverity(diagnostic.severity),
      rule: diagnostic.category ?? "biome",
      message: diagnostic.message ?? "Biome diagnostic",
    }));
  } catch {
    return stderr.trim()
      ? [
          {
            file: "",
            line: 0,
            column: 0,
            severity: "error",
            rule: "biome",
            message: stderr.trim(),
          },
        ]
      : [];
  }
}

function parseEslintIssues(stdout: string): HygieneIssue[] {
  try {
    const parsed = JSON.parse(stdout) as {
      filePath: string;
      messages: {
        severity: number;
        ruleId?: string | null;
        line: number;
        column: number;
        message: string;
      }[];
    }[];
    return parsed.flatMap((file) =>
      file.messages.map((issue) => ({
        file: file.filePath,
        line: issue.line,
        column: issue.column,
        severity: issue.severity === 2 ? ("error" as const) : ("warning" as const),
        rule: issue.ruleId ?? "eslint",
        message: issue.message,
      })),
    );
  } catch {
    return [];
  }
}

function parseRuffIssues(stdout: string): HygieneIssue[] {
  try {
    const parsed = JSON.parse(stdout) as {
      filename: string;
      location: { row: number; column: number };
      code: string;
      message: string;
    }[];
    return parsed.map((issue) => ({
      file: issue.filename,
      line: issue.location.row,
      column: issue.location.column,
      severity: "error",
      rule: issue.code,
      message: issue.message,
    }));
  } catch {
    return [];
  }
}

function normalizeSeverity(severity: string | undefined): HygieneIssue["severity"] {
  if (severity === "warning") {
    return "warning";
  }
  if (severity === "info") {
    return "info";
  }
  return "error";
}

function issueKey(issue: HygieneIssue): string {
  return [issue.file, issue.rule, issue.message].join(":");
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}
