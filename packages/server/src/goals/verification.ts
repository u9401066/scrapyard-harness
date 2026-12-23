// SPDX-License-Identifier: Apache-2.0
import type { ToolExecutor } from "@scrapyard/kernel";
import { codeHygieneInputSchema, type SubGoal } from "@scrapyard/protocol";
import { z } from "zod";
import { PolicyViolationError, WorkflowConflictError } from "../errors.js";
import type { ScopeAgentTools } from "../plugins/integration-access.js";
import type { EventStore } from "../store/event-store.js";

const checkOnly = codeHygieneInputSchema.extend({
  action: z.literal("check_only"),
  includeUnsafeFixes: z.literal(false).optional(),
});
const checkSchema = z.toJSONSchema(checkOnly);

// A specialist inspects evidence. Only the outer scheduler can dispatch more
// verifiers. Apply the limit after filtering, then recheck a live scoped bus
// at execution time, including forged calls that were never advertised.
export function verifierTools(tools: ReturnType<ScopeAgentTools>, check: () => void) {
  const allowed = (name: string) =>
    name !== "goals.verify_subgoal" &&
    (name === "code_hygiene" ? tools.has(name) : tools.isReadOnly?.(name) === true);
  const executor: ToolExecutor = {
    has: allowed,
    isReadOnly: allowed,
    execute(call, turn) {
      check();
      if (!allowed(call.name))
        throw new PolicyViolationError("Sub-goal verifier requires a read tool");
      if (call.name === "code_hygiene") checkOnly.parse(call.arguments);
      return tools.execute(call, turn);
    },
  };
  let step = 0;
  function select(routed: readonly string[], limit?: number) {
    check();
    const phase = tools
      .descriptors()
      .filter(
        (t) => t.name !== "goals.verify_subgoal" && (t.readOnly || t.name === "code_hygiene"),
      );
    const offered = phase.slice(0, limit).map((t) =>
      t.name === "code_hygiene"
        ? {
            ...t,
            readOnly: true,
            description: "Check modified files without applying fixes.",
            inputSchema: checkSchema,
          }
        : t,
    );
    return tools.recordSelection(offered, { step: ++step, phase, routed, limit });
  }
  return { executor, select };
}

export const verifierLeaseMs = 60_000;

// No database lock spans a model call. Recovery, renewal and final publication
// contend only for short, synchronous writes. A recovered run cannot be revived.
export function watchVerifier(
  store: EventStore,
  runId: string,
  goal: SubGoal,
  parent?: AbortSignal,
) {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  const invalid = () => {
    const run = store.getAgentRun(runId);
    if (run.status !== "running" || run.leaseExpiresAt === null || run.leaseExpiresAt <= Date.now())
      return "lease-lost";
    const current = store.getGoal(goal.sessionId, goal.id);
    if (
      current.revision !== goal.revision ||
      current.status !== goal.status ||
      current.updatedAt !== goal.updatedAt
    )
      return "goal-changed";
    if (parent?.aborted) return "cancelled";
    if (controller.signal.aborted) return "renewal-failed";
    return undefined;
  };
  const check = () => {
    const reason = invalid();
    if (reason) throw new WorkflowConflictError(reason);
  };
  const timer = setInterval(() => {
    try {
      store.goalTransaction(() => {
        check();
        store.renewAgentRunLease(runId, verifierLeaseMs);
      });
    } catch (error) {
      clearInterval(timer);
      controller.abort(error);
    }
  }, verifierLeaseMs / 3);
  timer.unref();
  return { check, invalid, signal, stop: () => clearInterval(timer) };
}
