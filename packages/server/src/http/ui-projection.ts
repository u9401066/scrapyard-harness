import type { EventRecord, UiNotification } from "@scrapyard/protocol";

/**
 * Translates low-level internal EventStore records into Codex-style stable
 * Thread / Turn / Item UI notifications so thin clients (VS Code, Web, ACP)
 * stay decoupled from internal server event schemas.
 */
export function projectUiNotification(event: EventRecord): UiNotification {
  const kind = mapKind(event.eventType);
  return {
    threadId: event.sessionId,
    turnId: event.agentRunId,
    kind,
    summary: summarizeEvent(event),
    data: {
      seq: event.seq,
      sessionSeq: event.sessionSeq,
      eventType: event.eventType,
      sourceClient: event.sourceClient,
      ...(event.eventType === "WORKFLOW_NOTE" ? { taskId: event.payload.taskId } : event.payload),
    },
    timestamp: event.createdAt,
  };
}

function mapKind(eventType: EventRecord["eventType"]): UiNotification["kind"] {
  switch (eventType) {
    case "SUBAGENT_DISPATCHED":
    case "MODEL_REQUESTED":
      return "turn.started";
    case "SUBAGENT_RESULT":
    case "COMPLETED":
    case "FAILED":
    case "SESSION_CANCELLED":
      return "turn.completed";
    case "GOAL_CREATED":
    case "GOAL_REVISED":
    case "GOAL_REVISION_PROPOSED":
    case "GOAL_VERIFIED":
    case "GOAL_SUPERSEDED":
    case "GOAL_OPTIONS_PROPOSED":
    case "GOAL_OPTIONS_APPLIED":
    case "GOAL_OPTIONS_DEFERRED":
      return "goal.updated";
    case "APPROVAL_REQUESTED":
      return "approval.requested";
    case "APPROVAL_RESOLVED":
      return "approval.resolved";
    case "TOOL_RESULT":
    case "HOOK_RESULT":
    case "CHECKPOINT_CREATED":
    case "REPAIR_ATTEMPTED":
    case "ESCALATED":
    case "CONTEXT_PROJECTED":
    case "REASONING_CHECKPOINT":
    case "REASONING_ASSISTED":
      return "item.completed";
    default:
      return "thread.updated";
  }
}

function summarizeEvent(event: EventRecord): string {
  const payload = event.payload;
  switch (event.eventType) {
    case "APPROVAL_REQUESTED":
      return `Approval required for ${String(payload.tool ?? "action")}: ${String(payload.summary ?? "")}`;
    case "APPROVAL_RESOLVED":
      return `Approval ${payload.approved === true ? "approved" : "rejected"}`;
    case "GOAL_CREATED":
    case "GOAL_REVISED":
    case "GOAL_VERIFIED":
    case "GOAL_SUPERSEDED":
    case "GOAL_REVISION_PROPOSED":
    case "GOAL_OPTIONS_PROPOSED":
    case "GOAL_OPTIONS_APPLIED":
    case "GOAL_OPTIONS_DEFERRED":
      return `${event.eventType}: ${String(payload.reason ?? payload.title ?? payload.goalId ?? payload.optionSetId ?? "")}`;
    case "REASONING_CHECKPOINT":
      return `Reasoning checkpoint: ${String(payload.hypothesis ?? "")}`;
    case "REASONING_ASSISTED":
      return `Reasoning assist (${String(payload.stage ?? "live")}): ${String((payload.advice as { hint?: string } | undefined)?.hint ?? "")}`;
    case "SESSION_PAUSED":
      return `Session paused${payload.reason ? `: ${String(payload.reason)}` : ""}`;
    case "SESSION_RESUMED":
      return "Session resumed";
    case "PROMPT_QUEUED":
      return `Queued follow-up: ${String(payload.content ?? "").slice(0, 120)}`;
    case "PROMPT_DEQUEUED":
      return payload.cancelled === true
        ? `Cleared ${String(payload.cleared ?? 0)} queued prompt(s)`
        : `Dispatched queued prompt: ${String(payload.content ?? "").slice(0, 120)}`;
    case "THINKING_UPDATED":
      return `Thinking level -> ${String(payload.level ?? "medium")}`;
    case "ANSWER_NOW_REQUESTED":
      return "Answer Now requested by user";
    case "TASK_RETRIED":
      return `Retrying task: ${String(payload.title ?? payload.taskId ?? "")}`;
    case "ULTRACODE_ENABLED":
      return payload.enabled === true ? "UltraCode mode enabled" : "UltraCode mode disabled";
    case "SUBAGENT_DISPATCHED":
      return `Dispatched ${String(payload.definition ?? payload.role ?? "subagent")}`;
    case "SUBAGENT_RESULT":
      return `${String(payload.definition ?? payload.role ?? "subagent")} ${payload.ok === true ? "passed" : "failed"}`;
    default:
      return event.eventType;
  }
}
