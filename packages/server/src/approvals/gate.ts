import { randomUUID } from "node:crypto";
import type { InteractiveApproval } from "@scrapyard/protocol";
import type { EventStore } from "../store/event-store.js";

type PendingApprovalEntry = {
  record: InteractiveApproval;
  resolve: (decision: { approved: boolean; note?: string }) => void;
  reject: (error: Error) => void;
};

/**
 * Bidirectional server-initiated approval gate (Codex App Server pattern):
 * pauses a running turn on `ask`-policy actions, emits APPROVAL_REQUESTED over
 * the EventStore PubSub to all connected clients (VS Code, /monitor, ACP), and
 * resumes cleanly once any authorized client resolves the approval.
 */
export class InteractiveApprovalGate {
  private readonly pending = new Map<string, PendingApprovalEntry>();
  private readonly history = new Map<string, InteractiveApproval>();

  constructor(private readonly store: EventStore) {}

  list(sessionId: string): InteractiveApproval[] {
    return [...this.history.values()]
      .filter((item) => item.sessionId === sessionId)
      .sort((left, right) => left.createdAt - right.createdAt);
  }

  listPending(sessionId?: string): InteractiveApproval[] {
    return [...this.pending.values()]
      .map((entry) => entry.record)
      .filter((record) => !sessionId || record.sessionId === sessionId);
  }

  requestApproval(
    sessionId: string,
    agentRunId: string,
    input: {
      tool: string;
      summary: string;
      payload?: Record<string, unknown>;
      signal?: AbortSignal;
      timeoutMs?: number;
    },
  ): Promise<{ approvalId: string; approved: boolean; note?: string }> {
    if (input.signal?.aborted) return Promise.reject(new Error("interactive approval cancelled"));
    const id = randomUUID();
    const record: InteractiveApproval = {
      id,
      sessionId,
      tool: input.tool,
      summary: input.summary,
      payload: input.payload ?? {},
      status: "pending",
      createdAt: Date.now(),
      resolvedAt: null,
    };
    this.history.set(id, record);
    this.store.appendEvent(sessionId, agentRunId, "APPROVAL_REQUESTED", {
      approvalId: id,
      tool: input.tool,
      summary: input.summary,
      payload: record.payload,
    });

    return new Promise((resolve, reject) => {
      const timeoutMs = input.timeoutMs ?? 300_000;
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) {
          return;
        }
        this.pending.delete(id);
        input.signal?.removeEventListener("abort", onAbort);
        record.status = "rejected";
        record.resolvedAt = Date.now();
        this.store.appendEvent(sessionId, agentRunId, "APPROVAL_RESOLVED", {
          approvalId: id,
          approved: false,
          note: "approval timed out",
        });
        resolve({ approvalId: id, approved: false, note: "approval timed out" });
      }, timeoutMs);
      timer.unref();

      const onAbort = () => {
        if (!this.pending.has(id)) {
          return;
        }
        clearTimeout(timer);
        this.pending.delete(id);
        record.status = "rejected";
        record.resolvedAt = Date.now();
        this.store.appendEvent(sessionId, agentRunId, "APPROVAL_RESOLVED", {
          approvalId: id,
          approved: false,
          note: "interactive approval cancelled",
        });
        reject(new Error("interactive approval cancelled"));
      };
      this.pending.set(id, {
        record,
        resolve: (decision) => {
          clearTimeout(timer);
          input.signal?.removeEventListener("abort", onAbort);
          resolve({ approvalId: id, ...decision });
        },
        reject: (error) => {
          clearTimeout(timer);
          input.signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
      });
      if (input.signal?.aborted) onAbort();
      else input.signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  resolveApproval(
    sessionId: string,
    approvalId: string,
    approved: boolean,
    note?: string,
  ): InteractiveApproval {
    const entry = this.pending.get(approvalId);
    if (!entry || entry.record.sessionId !== sessionId) {
      throw new Error(
        `pending approval ${JSON.stringify(approvalId)} was not found for session ${JSON.stringify(sessionId)}`,
      );
    }
    this.pending.delete(approvalId);
    entry.record.status = approved ? "approved" : "rejected";
    entry.record.resolvedAt = Date.now();
    this.store.appendEvent(
      sessionId,
      this.store.getOrchestratorRunId(sessionId),
      "APPROVAL_RESOLVED",
      {
        approvalId,
        approved,
        ...(note ? { note } : {}),
      },
      { sourceClient: "VSCODE" },
    );
    entry.resolve({ approved, ...(note ? { note } : {}) });
    return entry.record;
  }
}
