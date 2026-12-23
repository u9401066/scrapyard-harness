// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

export const improvementChanged = "workspace.improvement";
const count = z.number().int().nonnegative().safe();
const area = z.enum(["search", "memory", "planning", "editing", "client", "other"]);
export const improvementState = z.enum([
  "daily-cap",
  "discovery-backoff",
  "no-new-work",
  "endpoint",
  "usage",
  "model",
  "timeout",
  "interrupted",
  "duplicate",
  "role",
  "plan",
  "isolation",
  "missing-edit",
  "too-large",
  "unverified",
  "queued",
  "running",
  "paused",
  "production-busy",
  "disk-low",
  "service-or-version-unavailable",
  "safety-stop",
  "cooldown",
  "idle",
  "draft",
  "proposed",
  "skip",
  "invalid",
  "mismatch",
  "exact",
  "equivalent",
  "budget",
  "incomplete",
  "worker-error",
  "baseline",
  "busy",
  "scope",
  "stale",
  "unavailable",
  "unknown",
]);
const role = z.enum(["coder", "verifier", "explorer", "other"]);
const tool = z.enum([
  "coder.filesystem.read_file",
  "coder.code_search.read_symbol",
  "coder.apply_patch",
  "verifier.filesystem.read_file",
  "verifier.code_search.read_symbol",
  "verifier.git.diff",
  "verifier.git.status",
  "other",
]);
const turn = z
  .object({
    role,
    tools: z.array(tool).max(16),
    tokens: count,
    ms: count,
    phase: z.enum(["request", "response", "tool", "final"]),
  })
  .strict();
export const improvementRunSchema = z
  .object({
    started: count,
    ended: count.nullable(),
    kind: z.enum(["draft", "candidate", "control", "discovery", "other"]),
    area,
    stage: z.enum([
      "setup",
      "coder",
      "verifier",
      "plan",
      "inspect",
      "grade",
      "store-idea",
      "propose",
      "other",
    ]),
    status: improvementState,
    task: z.enum(["DONE", "BLOCKED", "IN_PROGRESS", "other"]),
    requests: count,
    tokens: count,
    cache: count,
    ms: count,
    toolErrors: count,
    truncated: count,
    roles: z.array(role).max(64),
    turns: z.array(turn).max(32).optional(),
    tools: z.array(tool).max(64),
    syntax: z.boolean().nullable(),
    boundary: z.boolean().nullable(),
    behavior: z.boolean().nullable(),
  })
  .strict();
export type ImprovementRun = z.infer<typeof improvementRunSchema>;
export const improvementSchema = z
  .object({
    next: z
      .enum([
        "candidate",
        "control",
        "draft",
        "discovery",
        "daily-cap",
        "no-new-work",
        "discovery-backoff",
        "safety-stop",
        "cooldown",
        "running",
        "idle",
        "other",
      ])
      .optional(),
    state: improvementState,
    checked: count,
    total: count,
    proposals: count,
    controls: count,
    directions: z
      .array(z.object({ area, proposals: count, readyForTests: count, verified: count }).strict())
      .max(8),
    runs: z.array(improvementRunSchema).max(20),
  })
  .strict();
export type ImprovementProgress = z.infer<typeof improvementSchema>;
