// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import {
  type PlannerGuidance,
  type PlanSpec,
  plannerGuidanceSchema,
  planSpecSchema,
} from "@scrapyard/protocol";
import { z } from "zod";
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
              dependencies: z.array(key).max(99).optional(),
            })
            .strict(),
        )
        .max(100),
    })
    .parse(input);
  const guidance: PlannerGuidance[] = [];
  const tasks = candidate.tasks.map(({ guidance: brief, ...task }) => {
    const id = randomUUID();
    for (const note of brief ?? []) guidance.push({ ...note, taskId: id });
    return { ...task, id };
  });
  const ids = new Map<string, string>();
  candidate.tasks.forEach(({ id }, index) => {
    if (id === undefined) return;
    if (ids.has(id)) throw Error("Ambiguous plan task identifier");
    ids.set(id, tasks[index]!.id);
  });
  for (const task of tasks)
    if (task.dependencies)
      task.dependencies = task.dependencies.map((dep) => {
        const id = ids.get(dep);
        if (!id) throw Error("Unknown task dependency");
        return id;
      });
  return { plan: planSpecSchema.parse({ ...candidate, tasks }), guidance };
}
