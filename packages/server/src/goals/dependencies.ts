// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from "node:sqlite";
import type { SubGoal, TaskRecord } from "@scrapyard/protocol";
import { WorkflowConflictError } from "../errors.js";

// Both tables use global primary keys. Creation must never act as a revision,
// even when an option batch contains the same ID twice. Check inside the write
// transaction, before each insert. Never disclose the owner of a conflicting ID.
export function requireNewGoalId(db: DatabaseSync, id: string) {
  if (
    db
      .prepare("SELECT 1 FROM goals WHERE id=? UNION ALL SELECT 1 FROM tasks WHERE id=?")
      .get(id, id)
  )
    throw new WorkflowConflictError("目標識別碼已使用，請使用新的識別碼或明確修訂既有目標。");
}

// Validate the whole graph after staging all revisions. A draft may depend on
// another draft. A task may depend only on a task that will exist at commit.
// Keep task edges as well as goal edges so a revision cannot erase a gate.
export function validateGoalDependencies(
  goals: readonly SubGoal[],
  tasks: readonly TaskRecord[],
  changed: ReadonlySet<string>,
  syncTasks: boolean,
) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const materialized = new Set(byId.keys());
  const edges = new Map(tasks.map((task) => [task.id, new Set(task.dependencies)]));
  for (const goal of goals) {
    const task = byId.get(goal.id);
    if (task && task.artifact?.goalId !== goal.id)
      throw new WorkflowConflictError("目標識別碼與既有計畫任務衝突，無法覆寫。");
    if (goal.status === "SUPERSEDED") {
      // A whole obsolete branch may be retired together. Keep its stored
      // edges for audit, but no live task may wait on one of these nodes.
      if (task?.status !== "DONE") edges.delete(goal.id);
      continue;
    }
    if (new Set(goal.dependsOn).size !== goal.dependsOn.length)
      throw new WorkflowConflictError("目標的前置項目不可重複。");
    if (syncTasks && changed.has(goal.id) && goal.status !== "VERIFIED") materialized.add(goal.id);
    const dependencies = edges.get(goal.id) ?? new Set<string>();
    for (const dependency of goal.dependsOn) dependencies.add(dependency);
    edges.set(goal.id, dependencies);
  }

  // Iterative traversal also covers histories longer than a single goal batch.
  const waiting = new Map<string, string[]>();
  const ready: string[] = [];
  for (const [id, dependencies] of edges) {
    if (!dependencies.size) ready.push(id);
    for (const dependency of dependencies) {
      if (dependency === id || !edges.has(dependency))
        throw new WorkflowConflictError(
          "前置目標或任務必須屬於此工作階段，且不可指定自己或已替換的目標。",
        );
      if (materialized.has(id) && !materialized.has(dependency))
        throw new WorkflowConflictError("請先同步前置目標，或在同一批次同步。");
      const children = waiting.get(dependency) ?? [];
      children.push(id);
      waiting.set(dependency, children);
    }
  }
  for (const completed of ready) {
    for (const child of waiting.get(completed) ?? []) {
      const dependencies = edges.get(child);
      if (!dependencies) throw new WorkflowConflictError("前置項目無效。");
      dependencies.delete(completed);
      if (!dependencies.size) ready.push(child);
    }
  }
  if (ready.length !== edges.size) throw new WorkflowConflictError("目標與任務之間不可循環依賴。");
}
