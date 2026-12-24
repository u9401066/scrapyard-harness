// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import {
  type PlannerGuidance,
  type PlanSpec,
  type PlanTask,
  plannerGuidanceSchema,
  planSpecSchema,
  planTaskSchema,
} from "@scrapyard/protocol";
import { z } from "zod";
import { namedEditFiles } from "./edit-targets.js";
// Provider keys are local references. Allocate every ID before linking forward edges.
export function remapPlan(input: unknown): PlanSpec {
  return remapGeneration(input).plan;
}
export function remapGeneration(input: unknown) {
  const key = z.string().trim().min(1).max(128);
  const candidate = z
    .object({
      objective: z.string(),
      summary: z.string(),
      tasks: z
        .array(
          z
            .object({
              id: key.optional(),
              guidance: z
                .union([
                  z.array(plannerGuidanceSchema).min(1).max(4),
                  plannerGuidanceSchema.transform((n) => [n]),
                ])
                .optional(),
              title: z.string(),
              verification: z.string(),
              milestones: z
                .array(planTaskSchema.pick({ title: true, verification: true }))
                .min(1)
                .max(8)
                .optional(),
              dependencies: z.array(key).max(99).optional(),
            })
            .strict(),
        )
        .max(100),
    })
    .parse(input);
  const guidance: PlannerGuidance[] = [];
  // Resolve references to each group's final deliverable, even for forward edges.
  const groups = candidate.tasks.map((task) => ({ task, id: randomUUID() }));
  const ids = new Map<string, string>();
  let total = 0;
  for (const { task, id } of groups) {
    total += 1 + (task.milestones?.length ?? 0);
    if (total > 100) throw Error("Expanded plan exceeds 100 tasks");
    if (task.id === undefined) continue;
    if (ids.has(task.id)) throw Error("Ambiguous plan task identifier");
    ids.set(task.id, id);
  }
  const tasks: PlanTask[] = [];
  for (const { task, id } of groups) {
    let dependencies = task.dependencies?.map((dep) => {
      const target = ids.get(dep);
      if (!target) throw Error("Unknown task dependency");
      return target;
    });
    const steps = [
      ...(task.milestones ?? []).map((step) => ({ ...step, id: randomUUID() })),
      { title: task.title, verification: task.verification, id },
    ];
    const earlier = new Set<string>();
    for (const step of steps) {
      // A provider may use the parent as a group summary and ask the last
      // worker to redo earlier edits. Request a fresh plan, never rewrite it.
      if (task.milestones) {
        const targets = namedEditFiles(step.title);
        if (targets.some((file) => earlier.has(file)) && targets.some((file) => !earlier.has(file)))
          throw Error(
            "Milestone titles overlap. Describe just the remaining edit or use separate tasks with dependencies for a multi-file change.",
          );
        for (const file of targets) earlier.add(file);
      }
      tasks.push({ ...step, ...(dependencies ? { dependencies } : {}) });
      for (const note of task.guidance ?? []) guidance.push({ ...note, taskId: step.id });
      dependencies = [step.id];
    }
  }
  return { plan: planSpecSchema.parse({ ...candidate, tasks }), guidance };
}
