import type { ToolScope } from "@scrapyard/plugins";
import type { TermExecInput, TerminalResult, TermSessionInput } from "@scrapyard/protocol";
import type { TerminalExecRunner } from "./exec-runner.js";
import type { PtySessionManager } from "./pty-manager.js";

export interface ITerminalBackend {
  readonly mode: "REMOTE_REPO" | "VSCODE_LOCAL";
  exec(worktreePath: string, scope: ToolScope, input: TermExecInput): Promise<TerminalResult>;
  session(worktreePath: string, scope: ToolScope, input: TermSessionInput): Promise<TerminalResult>;
  close(): Promise<void>;
}

export class RemoteTerminalBackend implements ITerminalBackend {
  readonly mode = "REMOTE_REPO" as const;

  constructor(
    private readonly execRunner: TerminalExecRunner,
    private readonly pty: PtySessionManager,
  ) {}

  async exec(
    worktreePath: string,
    scope: ToolScope,
    input: TermExecInput,
  ): Promise<TerminalResult> {
    return this.execRunner.run(worktreePath, scope.sessionId, input, scope.agentRunId);
  }

  async session(
    worktreePath: string,
    scope: ToolScope,
    input: TermSessionInput,
  ): Promise<TerminalResult> {
    if (input.action === "spawn") {
      return this.pty.spawn(scope.sessionId, scope.agentRunId, worktreePath, input);
    }
    if (input.action === "send") {
      return this.pty.send(scope.sessionId, scope.agentRunId, input);
    }
    if (input.action === "wait_for") {
      return this.pty.waitFor(scope.sessionId, scope.agentRunId, input);
    }
    if (input.action === "snapshot") {
      return this.pty.snapshotResult(scope.sessionId, scope.agentRunId, input.sessionId);
    }
    return this.pty.kill(scope.sessionId, scope.agentRunId, input.sessionId);
  }

  async close(): Promise<void> {
    await this.pty.close();
  }
}
