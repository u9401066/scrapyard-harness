// SPDX-License-Identifier: Apache-2.0
import type { GoalOptionSet } from "@scrapyard/protocol";
import type { EventStore } from "../store/event-store.js";

type Deadline = { sessionId: string; optionId: string; dueAt: number; proposalSeq: number };

// Only a newly proposed, opted-in wait has a durable deadline. Do not infer
// permission from an open (including pre-migration) option set.
export class GoalDeadlines {
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(private readonly store: EventStore) {}

  save(optionId: string, seq: number, dueAt: number) {
    this.store.database
      .prepare("INSERT INTO goal_option_deadlines (option_id,proposal_seq,due_at) VALUES (?,?,?)")
      .run(optionId, seq, dueAt);
  }

  remove(id: string) {
    this.store.database.prepare("DELETE FROM goal_option_deadlines WHERE option_id=?").run(id);
  }

  list(optionId?: string) {
    const sql = `SELECT s.session_id AS sessionId, d.option_id AS optionId,
      d.due_at AS dueAt,d.proposal_seq AS proposalSeq FROM goal_option_deadlines d
      JOIN goal_option_sets s ON s.id=d.option_id WHERE s.status='open'`;
    return (
      optionId
        ? this.store.database.prepare(`${sql} AND d.option_id=?`).all(optionId)
        : this.store.database.prepare(`${sql} ORDER BY d.due_at,d.proposal_seq`).all()
    ) as Deadline[];
  }

  arm(id: string, dueAt: number, resolve: () => void) {
    this.clear(id);
    const wake = () => {
      this.timers.delete(id);
      if (Date.now() < dueAt) this.arm(id, dueAt, resolve);
      else resolve();
    };
    const timer = setTimeout(wake, Math.max(0, dueAt - Date.now()));
    timer.unref();
    this.timers.set(id, timer);
  }

  clear(id: string) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
  }

  stop() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  // Only automatic fallback is constrained by this snapshot. A changed
  // decision is still available for explicit human selection.
  unchanged({ sessionId, proposalSeq }: Deadline) {
    const session = this.store.getSession(sessionId);
    return (
      session.status === "RUNNING" &&
      !this.store.isSessionPaused(sessionId) &&
      !this.store.database
        .prepare(`SELECT 1 FROM events WHERE session_id=? AND seq>?
        AND event_type IN ('PLAN_CREATED','PLAN_APPROVED','PLAN_REJECTED','MODE_CHANGED',
         'SESSION_PAUSED','SESSION_CANCELLED','CHECKPOINT_RESTORED','WORKFLOW_GATE',
         'GOAL_CREATED','GOAL_REVISED','GOAL_SUPERSEDED','GOAL_VERIFIED','GOAL_VERIFICATION_BLOCKED',
         'INTEGRATION_ACCESS_CHANGED','AGENT_RECIPE_APPLIED','WORK_AGENT_COMPOSED','AGENT_RECOVERED')
         LIMIT 1`)
        .get(sessionId, proposalSeq)
    );
  }

  defer(
    set: GoalOptionSet,
    reason: "cancelled" | "context-changed" | "requires-selection" | "invalid-selection",
  ) {
    this.remove(set.id);
    this.store.appendEvent(
      set.sessionId,
      this.store.getOrchestratorRunId(set.sessionId),
      "GOAL_OPTIONS_DEFERRED",
      { optionSetId: set.id, reason },
      { sourceClient: "SYSTEM" },
    );
  }
}

export function recommendations(set: GoalOptionSet, active: ReadonlySet<string>) {
  const selections: Record<string, string[]> = Object.create(null);
  let count = 0;
  for (const group of set.groups) {
    const chosen = group.options.filter((o) => o.recommended);
    if (
      (group.required && !chosen.length) ||
      (group.selectionMode === "single" && chosen.length > 1) ||
      chosen.some((o) =>
        o.operations.some(
          (op) => op.op === "supersede" || (op.op === "refine" && !active.has(op.goalId)),
        ),
      )
    )
      return;
    selections[group.id] = chosen.map((o) => o.id);
    count += chosen.length;
  }
  return count ? selections : undefined;
}
