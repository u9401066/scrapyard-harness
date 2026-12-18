// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { githubProjectSchema } from "./projects.js";
export const githubWorkUrl = z
  .string()
  .max(210)
  .regex(/^https:\/\/github\.com\/[a-zA-Z0-9-]+\/[A-Za-z0-9_.-]+\/(?:issues|pull)\/[1-9]\d{0,9}$/)
  .refine((url) => githubProjectSchema.safeParse(url.split("/").slice(3, 5).join("/")).success);
const target = { id: z.string().uuid(), url: githubWorkUrl };
export const githubWorkRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({ action: z.literal("begin") }),
  z.strictObject({ action: z.literal("poll") }),
  z.strictObject({ action: z.literal("disconnect") }),
  z.strictObject({ action: z.literal("preview"), ...target }),
  z.strictObject({
    action: z.literal("share"),
    ...target,
    approved: z.literal(true),
    proof: z.string().uuid(),
  }),
  z.strictObject({ action: z.literal("unlink"), ...target, approved: z.literal(true) }),
]);
export const githubWorkLink = z.strictObject({
  url: githubWorkUrl,
  state: z.enum(["open", "closed", "merged"]),
  checkedAt: z.number(),
});
export const githubWorkResponse = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("disabled") }),
  z.strictObject({ status: z.literal("idle") }),
  z.strictObject({
    status: z.literal("pending"),
    code: z.string().regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/),
    wait: z.number(),
    expires: z.number(),
  }),
  z.strictObject({
    status: z.literal("connected"),
    expires: z.number(),
    preview: githubWorkLink
      .extend({ title: z.string().max(160), proof: z.string().uuid() })
      .optional(),
  }),
]);
export type GitHubWorkRequest = z.infer<typeof githubWorkRequest>;
export type GitHubWorkResponse = z.infer<typeof githubWorkResponse>;
export type GitHubWorkLink = z.infer<typeof githubWorkLink>;
