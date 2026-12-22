import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { TermExecInput, TerminalResult } from "@scrapyard/protocol";
import { resolveWorkspacePath } from "../code-search/workspace.js";
import type { DeltaBus } from "../http/delta-bus.js";
import { sanitizedChildEnv } from "./env.js";
import { offlineCommand } from "./offline.js";
import { foldOutput } from "./output-folder.js";
import { parseTestSummary } from "./test-parser.js";

const MAX_RAW_BYTES = 2 * 1024 * 1024;

export class TerminalExecRunner {
  constructor(
    private readonly logRoot: string,
    private readonly deltaBus?: DeltaBus,
  ) {}

  async run(
    worktreePath: string,
    sessionId: string,
    input: TermExecInput,
    agentRunId?: string,
  ): Promise<TerminalResult> {
    const cwd = input.cwd ? await resolveWorkspaceDirectory(worktreePath, input.cwd) : worktreePath;
    const runId = randomUUID();
    const logDirectory = path.join(this.logRoot, sessionId);
    await fs.mkdir(logDirectory, { recursive: true });
    const logPath = path.join(logDirectory, `${runId}.log`);
    const started = performance.now();
    const result = await spawnCommand(input.command, input.args, {
      cwd,
      timeoutMs: input.timeoutMs,
      logPath,
      onChunk:
        this.deltaBus && agentRunId
          ? (stream, chunk) => {
              this.deltaBus?.publish({
                sessionId,
                agentRunId,
                kind: "terminal.delta",
                stream,
                chunk,
                meta: { command: input.command },
                timestamp: Date.now(),
              });
            }
          : undefined,
    });
    const folded = foldOutput(result.stdout, result.stderr, {
      exitCode: result.exitCode,
      foldMode: input.foldMode,
      maxCharacters: input.maxOutputChars,
    });
    const testSummary = parseTestSummary(result.stdout, result.stderr);
    return {
      sessionId: null,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      stdout: folded.stdout,
      stderr: folded.stderr,
      snapshot: null,
      durationMs: Math.round(performance.now() - started),
      logPath,
      ...(testSummary ? { testSummary } : {}),
    };
  }
}

async function spawnCommand(
  command: string,
  args: string[],
  options: {
    cwd: string;
    timeoutMs: number;
    logPath: string;
    onChunk?: ((stream: "stdout" | "stderr", chunk: string) => void) | undefined;
  },
): Promise<{
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}> {
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  const log = await fs.open(options.logPath, "w");
  const [program, ...argv] = offlineCommand(command, args);
  const child = spawn(program, argv, {
    cwd: options.cwd,
    shell: false,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    env: sanitizedChildEnv(),
  });
  let bytes = 0;
  const pendingWrites: Promise<void>[] = [];
  const append = async (stream: "stdout" | "stderr", chunk: Buffer): Promise<void> => {
    const remaining = Math.max(0, MAX_RAW_BYTES - bytes);
    const stored = chunk.subarray(0, remaining);
    bytes += stored.length;
    (stream === "stdout" ? stdout : stderr).push(stored);
    const text = chunk.toString();
    if (options.onChunk && text.length > 0) {
      options.onChunk(stream, text);
    }
    await log.appendFile(`[${stream}] ${text}`);
  };
  child.stdout.on("data", (chunk: Buffer) => {
    pendingWrites.push(append("stdout", chunk));
  });
  child.stderr.on("data", (chunk: Buffer) => {
    pendingWrites.push(append("stderr", chunk));
  });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    terminateProcessGroup(child.pid, "SIGTERM");
    setTimeout(() => terminateProcessGroup(child.pid, "SIGKILL"), 500).unref();
  }, options.timeoutMs);
  timeout.unref();
  let exit: { exitCode: number | null };
  try {
    exit = await new Promise<{ exitCode: number | null }>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (exitCode) => resolve({ exitCode }));
    });
    await Promise.all(pendingWrites);
  } finally {
    clearTimeout(timeout);
    await log.close();
  }
  return {
    exitCode: exit.exitCode,
    timedOut,
    stdout: Buffer.concat(stdout).toString(),
    stderr: Buffer.concat(stderr).toString(),
  };
}

function terminateProcessGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) {
    return;
  }
  try {
    process.kill(process.platform === "win32" ? pid : -pid, signal);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) {
      throw error;
    }
  }
}

async function resolveWorkspaceDirectory(worktreePath: string, cwd: string): Promise<string> {
  const resolved = await resolveWorkspacePath(worktreePath, cwd);
  if (!(await fs.stat(resolved)).isDirectory()) {
    throw new Error(`${cwd} is not a directory`);
  }
  return resolved;
}
