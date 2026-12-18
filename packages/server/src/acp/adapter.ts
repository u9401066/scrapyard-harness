import {
  HARNESS_VERSION,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type SubGoalInput,
  subGoalInputSchema,
  type UiNotification,
} from "@scrapyard/protocol";
import { projectUiNotification } from "../http/ui-projection.js";
import type { Services } from "../services.js";

export type AcpNotificationSink = (notification: {
  jsonrpc: "2.0";
  method: "session/update";
  params: UiNotification;
}) => void;

/**
 * Thin Agent Client Protocol (ACP) JSON-RPC bridge (Kimi Code / Zed / JetBrains pattern):
 * lets any ACP-compatible editor drive Scrapyard's remote durable sessions, living goals,
 * and interactive approvals without editor-specific custom extensions.
 */
export class AcpAdapter {
  private readonly subscriptions = new Map<string, () => void>();

  constructor(
    private readonly services: Services,
    private readonly emit?: AcpNotificationSink,
  ) {}

  close(): void {
    for (const unsubscribe of this.subscriptions.values()) {
      unsubscribe();
    }
    this.subscriptions.clear();
  }

  async handle(request: JsonRpcRequest): Promise<JsonRpcResponse> {
    try {
      const result = await this.dispatch(request.method, request.params ?? {});
      return { jsonrpc: "2.0", id: request.id, result };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id: request.id,
        error: {
          code: -32603,
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  private async dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === "initialize") {
      return {
        protocolVersion: 1,
        agentInfo: {
          name: "scrapyard-harness",
          version: HARNESS_VERSION,
        },
        agentCapabilities: {
          livingGoals: true,
          interactiveApprovals: true,
          atomicFork: true,
          promptCapabilities: { embeddedContext: true },
        },
      };
    }

    if (method === "session/new") {
      const repoId = requireString(params, "repoId");
      const session = await this.services.engine.createSession(repoId);
      this.subscribeSession(session.id);
      return {
        sessionId: session.id,
        worktreePath: session.worktreePath,
        workflowMode: session.workflowMode,
      };
    }

    if (method === "session/goals") {
      const sessionId = requireString(params, "sessionId");
      if (!this.services.goals) {
        throw new Error("scrapyard-goal-mode plugin is not installed");
      }
      const rawGoals = Array.isArray(params.goals) ? params.goals : [];
      if (rawGoals.length === 0) {
        return { goals: this.services.goals.listGoals(sessionId) };
      }
      const parsed: SubGoalInput[] = rawGoals.map((item) => subGoalInputSchema.parse(item));
      const goals = this.services.goals.setGoals(sessionId, { goals: parsed, syncTasks: true });
      return { goals };
    }

    if (method === "session/prompt") {
      const sessionId = requireString(params, "sessionId");
      const prompt = requireString(params, "prompt");
      this.subscribeSession(sessionId);
      const session = this.services.engine.getSession(sessionId);
      if (session.workflowMode === "PLAN") {
        const { plan, planSeq } = await this.services.engine.planForReview(sessionId, prompt);
        if (params.autoApprove === true) {
          await this.services.engine.resolveApproval(sessionId, true, planSeq);
          const execution = await this.services.multiAgent.executeReadyTasks(sessionId);
          return { stopReason: "end_turn", plan, execution };
        }
        return { stopReason: "awaiting_approval", plan, planSeq };
      }
      await this.services.engine.steer(sessionId, prompt, "VSCODE");
      const execution = await this.services.multiAgent.executeReadyTasks(sessionId);
      return { stopReason: "end_turn", execution };
    }

    if (method === "session/cancel") {
      const sessionId = requireString(params, "sessionId");
      return this.services.multiAgent.cancel(sessionId);
    }

    if (method === "approval/respond") {
      const sessionId = requireString(params, "sessionId");
      const approvalId = requireString(params, "approvalId");
      const approved = params.approved === true;
      const note = typeof params.note === "string" ? params.note : undefined;
      return this.services.approvals.resolveApproval(sessionId, approvalId, approved, note);
    }

    throw new Error(`unsupported ACP method ${JSON.stringify(method)}`);
  }

  private subscribeSession(sessionId: string): void {
    if (!this.emit || this.subscriptions.has(sessionId)) {
      return;
    }
    const emit = this.emit;
    const unsubStore = this.services.store.subscribe(sessionId, (event) => {
      emit({
        jsonrpc: "2.0",
        method: "session/update",
        params: projectUiNotification(event),
      });
    });
    const unsubDelta = this.services.deltaBus.subscribe(sessionId, (delta) => {
      emit({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          threadId: delta.sessionId,
          turnId: delta.agentRunId,
          kind: "item.completed",
          summary: `[${delta.kind}] ${delta.chunk.slice(0, 120)}`,
          data: {
            deltaKind: delta.kind,
            chunk: delta.chunk,
            ...(delta.stream ? { stream: delta.stream } : {}),
            ...(delta.meta ? { meta: delta.meta } : {}),
          },
          timestamp: delta.timestamp,
        },
      });
    });
    this.subscriptions.set(sessionId, () => {
      unsubStore();
      unsubDelta();
    });
  }
}

function requireString(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`ACP parameter ${JSON.stringify(key)} must be a non-empty string`);
  }
  return value.trim();
}
