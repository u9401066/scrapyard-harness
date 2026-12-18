// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { projectGroupSchema, projectOpenSchema } from "./projects.js";

export const taskSubmissionSchema = projectOpenSchema
  .omit({ sessionId: true })
  .extend({
    requestId: z.string().uuid(),
    objective: z.string().trim().min(1).max(4000),
  })
  .strict();
export type TaskSubmission = z.infer<typeof taskSubmissionSchema>;
export const taskReceiptSchema = z.object({ id: z.string().uuid() }).strict();
const count = z.number().int().nonnegative();
export const taskCenterSchema = z
  .object({
    groups: projectGroupSchema.array(),
    tasks: z.array(
      z
        .object({
          id: z.string().uuid(),
          repoId: z.string(),
          archived: z.boolean().optional(),
          workId: z.string().uuid().optional(),
          projectName: z.string().optional(),
          title: z.string(),
          step: z.string().nullable(),
          state: z.enum([
            "WAITING_APPROVAL",
            "BLOCKED",
            "FAILED",
            "HELD",
            "PAUSED",
            "INTERRUPTED",
            "PLANNING",
            "IN_PROGRESS",
            "PENDING",
            "COMPLETED",
            "STEPS_DONE",
            "IDLE",
            "REJECTED",
            "CANCELLED",
          ]),
          attention: z.boolean(),
          decisions: count,
          done: count,
          total: count,
          checkpoints: count,
          updatedAt: count,
        })
        .strict(),
    ),
  })
  .strict();
export type TaskCenter = z.infer<typeof taskCenterSchema>;
export type WorkspaceTask = TaskCenter["tasks"][number];
