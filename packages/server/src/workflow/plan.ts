// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { type PlanSpec, planSpecSchema } from "@scrapyard/protocol";
import { z } from "zod";
// Provider keys are local references. Allocate every ID before linking forward edges.
export function remapPlan(input: unknown): PlanSpec {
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
              title: z.string(),
              verification: z.string(),
              dependencies: z.array(key).max(99).optional(),
            })
            .strict(),
        )
        .max(100),
    })
    .parse(input);
  const tasks = candidate.tasks.map((t) => ({ ...t, id: randomUUID() }));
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
  return planSpecSchema.parse({ ...candidate, tasks });
}
