import { createHash, randomUUID } from "node:crypto";
import type { TerminalResult, TermSessionInput } from "@scrapyard/protocol";
import xtermHeadless from "@xterm/headless";
import type { IPty } from "node-pty";
import { resolveWorkspacePath } from "../code-search/workspace.js";
import { sanitizedChildEnv } from "./env.js";
import { offlineCommand } from "./offline.js";

const { Terminal } = xtermHeadless;

type NodePtyModule = typeof import("node-pty");

async function loadNodePty(): Promise<NodePtyModule> {
  try {
    return await import("node-pty");
  } catch (error) {
    throw new Error(
      `node-pty native module is unavailable; run "npm rebuild node-pty" or "npx node-gyp rebuild -C node_modules/node-pty": ${errorMessage(error)}`,
    );
  }
}

type PtySession = {
  id: string;
  sessionId: string;
  agentRunId: string;
  worktreePath: string;
  pty: IPty;
  terminal: InstanceType<typeof Terminal>;
  createdAt: number;
  exitCode: number | null;
  raw: string[];
};

export class PtySessionManager {
  private readonly sessions = new Map<string, PtySession>();

  async spawn(
    sessionId: string,
    agentRunId: string,
    worktreePath: string,
    input: Extract<TermSessionInput, { action: "spawn" }>,
  ): Promise<TerminalResult> {
    const { spawn } = await loadNodePty();
    const cwd = input.cwd ? await resolveWorkspacePath(worktreePath, input.cwd) : worktreePath;
    const id = randomUUID();
    const terminal = new Terminal({
      cols: 120,
      rows: 40,
      allowProposedApi: true,
      scrollback: 5_000,
      convertEol: false,
      logLevel: "off",
    });
    const [program, ...argv] = offlineCommand(input.command, input.args);
    const pty = spawn(program, argv, {
      cwd,
      env: sanitizedChildEnv(),
      cols: 120,
      rows: 40,
      name: "xterm-256color",
    });
    const session: PtySession = {
      id,
      sessionId,
      agentRunId,
      worktreePath,
      pty,
      terminal,
      createdAt: Date.now(),
      exitCode: null,
      raw: [],
    };
    pty.onData((data) => {
      session.raw.push(data);
      terminal.write(data);
    });
    pty.onExit(({ exitCode }) => {
      session.exitCode = exitCode;
    });
    this.sessions.set(id, session);
    await sleep(100);
    return this.result(session, false, performance.now());
  }

  async send(
    sessionId: string,
    agentRunId: string,
    input: Extract<TermSessionInput, { action: "send" }>,
  ): Promise<TerminalResult> {
    const session = this.owned(input.sessionId, sessionId, agentRunId);
    session.pty.write(input.input);
    return this.result(session, false, performance.now());
  }

  async waitFor(
    sessionId: string,
    agentRunId: string,
    input: Extract<TermSessionInput, { action: "wait_for" }>,
  ): Promise<TerminalResult> {
    const session = this.owned(input.sessionId, sessionId, agentRunId);
    const started = performance.now();
    let regex: RegExp | null = null;
    if (input.waitForRegex) {
      try {
        regex = new RegExp(input.waitForRegex, "m");
      } catch (error) {
        throw new Error(`invalid waitForRegex: ${errorMessage(error)}`);
      }
    }
    let stableHash = "";
    let stableSince = Date.now();
    while (performance.now() - started < input.timeoutMs) {
      const snapshot = this.snapshot(session);
      if (regex?.test(snapshot)) {
        return this.result(session, false, started);
      }
      const hash = createHash("sha256").update(snapshot).digest("hex");
      if (hash === stableHash && Date.now() - stableSince >= 500) {
        return this.result(session, false, started);
      }
      if (hash !== stableHash) {
        stableHash = hash;
        stableSince = Date.now();
      }
      if (session.exitCode !== null && !regex) {
        return this.result(session, false, started);
      }
      await sleep(25);
    }
    return this.result(session, true, started);
  }

  snapshotResult(sessionId: string, agentRunId: string, ptySessionId: string): TerminalResult {
    return this.result(this.owned(ptySessionId, sessionId, agentRunId), false, performance.now());
  }

  kill(sessionId: string, agentRunId: string, ptySessionId: string): TerminalResult {
    const session = this.owned(ptySessionId, sessionId, agentRunId);
    session.pty.kill("SIGTERM");
    this.sessions.delete(session.id);
    const result = this.result(session, false, performance.now());
    session.terminal.dispose();
    return result;
  }

  async close(): Promise<void> {
    for (const session of this.sessions.values()) {
      session.pty.kill("SIGTERM");
      session.terminal.dispose();
    }
    this.sessions.clear();
  }

  private owned(ptySessionId: string, sessionId: string, agentRunId: string): PtySession {
    const session = this.sessions.get(ptySessionId);
    if (!session) {
      throw new Error(`terminal session ${JSON.stringify(ptySessionId)} was not found`);
    }
    if (session.sessionId !== sessionId || session.agentRunId !== agentRunId) {
      throw new Error("terminal session belongs to a different session/agent run");
    }
    return session;
  }

  private result(session: PtySession, timedOut: boolean, started: number): TerminalResult {
    return {
      sessionId: session.id,
      exitCode: session.exitCode,
      timedOut,
      stdout: "",
      stderr: "",
      snapshot: this.snapshot(session),
      durationMs: Math.max(0, Math.round(performance.now() - started)),
      logPath: null,
    };
  }

  private snapshot(session: PtySession): string {
    const buffer = session.terminal.buffer.active;
    const first = Math.max(0, buffer.baseY);
    const last = Math.min(buffer.length, first + session.terminal.rows);
    const lines: string[] = [];
    for (let index = first; index < last; index += 1) {
      lines.push(buffer.getLine(index)?.translateToString(true) ?? "");
    }
    return lines.join("\n").replace(/\n+$/, "");
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
