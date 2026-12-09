import { randomUUID } from "node:crypto";
import type { ToolScope } from "@scrapyard/plugins";
import type { TermExecInput, TerminalResult, TermSessionInput } from "@scrapyard/protocol";
import type { EventStore } from "../store/event-store.js";
import { TerminalApprovalGuard } from "./approval.js";
import type { ITerminalBackend } from "./backend.js";

export class SmartTerminalService {
  private readonly approval = new TerminalApprovalGuard();

  constructor(
    private readonly store: EventStore,
    private readonly backend: ITerminalBackend,
  ) {}

  async exec(scope: ToolScope, input: TermExecInput): Promise<TerminalResult> {
    const { session, worktreePath } = this.requireActWorktree(scope);
    const callId = randomUUID();
    this.store.appendEvent(session.id, scope.agentRunId, "TOOL_PROPOSED", {
      tool: "term_exec",
      toolCallId: callId,
      command: input.command,
      args: input.args,
      cwd: input.cwd ?? ".",
      worktreePath,
    });
    let result: TerminalResult;
    try {
      this.approval.validate(input.command, input.args);
      result = await this.backend.exec(worktreePath, scope, input);
    } catch (error) {
      this.store.appendEvent(session.id, scope.agentRunId, "TOOL_RESULT", {
        tool: "term_exec",
        toolCallId: callId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    this.store.appendEvent(session.id, scope.agentRunId, "TOOL_RESULT", {
      tool: "term_exec",
      toolCallId: callId,
      ok: true,
      ...result,
    });
    return result;
  }

  async session(scope: ToolScope, input: TermSessionInput): Promise<TerminalResult> {
    const { session, worktreePath } = this.requireActWorktree(scope);
    const callId = randomUUID();
    this.store.appendEvent(session.id, scope.agentRunId, "TOOL_PROPOSED", {
      tool: "term_session",
      toolCallId: callId,
      action: input.action,
      sessionId: "sessionId" in input ? input.sessionId : undefined,
      worktreePath,
    });
    let result: TerminalResult;
    try {
      if (input.action === "spawn") {
        this.approval.validate(input.command, input.args);
      }
      result = await this.backend.session(worktreePath, scope, input);
    } catch (error) {
      this.store.appendEvent(session.id, scope.agentRunId, "TOOL_RESULT", {
        tool: "term_session",
        toolCallId: callId,
        action: input.action,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    this.store.appendEvent(session.id, scope.agentRunId, "TOOL_RESULT", {
      tool: "term_session",
      toolCallId: callId,
      action: input.action,
      ok: true,
      ...result,
    });
    return result;
  }

  async close(): Promise<void> {
    await this.backend.close();
  }

  private requireActWorktree(scope: ToolScope) {
    const session = this.store.getSession(scope.sessionId);
    if (session.workflowMode !== "ACT") {
      throw new Error("terminal tools are hidden until Plan approval enters ACT mode");
    }
    const run = this.store.getAgentRun(scope.agentRunId);
    return {
      session,
      worktreePath: run.worktreePath ?? session.worktreePath,
    };
  }
}
