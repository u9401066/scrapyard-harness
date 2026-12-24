// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

export const improvementChanged = "workspace.improvement";
const count = z.number().int().nonnegative().safe();
const area = z.enum(["search", "memory", "planning", "editing", "client", "other"]);
export const improvementState = z.enum([
  "daily-cap",
  "review-backlog",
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
// Stable public aliases only. Hosts pin the native model ID and endpoint locally.
export const improvementLaneIds = ["glimmer", "inkling", "ds1214"] as const;
const lane = z.enum(improvementLaneIds);
const stamp = count.max(8_640_000_000_000_000);
const next = z.enum([
  "candidate",
  "control",
  "draft",
  "discovery",
  "daily-cap",
  "review-backlog",
  "no-new-work",
  "discovery-backoff",
  "safety-stop",
  "cooldown",
  "running",
  "idle",
  "other",
]);
const schedule = {
  state: improvementState,
  checked: stamp,
  earliest: stamp.positive().optional(),
  lastSuccess: stamp.positive().optional(),
  remaining: count.optional(),
  discoveries24h: count.optional(),
  health: z.enum(["healthy", "unavailable", "unknown"]).optional(),
  next: next.optional(),
};
export const improvementLaneSchema = z.strictObject({ lane, ...schedule });
export type ImprovementLane = z.infer<typeof improvementLaneSchema>;
// Only named public functions and discrete states may cross the device boundary.
// Workspace paths, source, model prose and private receipt identifiers stay local.
export const improvementTargets = {
  search: [
    "scriptLanguage",
    "contextLines",
    "scriptGlobs",
    "findNamedDeclaration",
    "signatureLine",
    "nodeLabel",
  ],
  memory: ["terms", "rankCards", "finding", "cleanLog", "clip"],
  planning: ["planInputWindow", "estimateTokens", "completionWasCut", "triggerTokens"],
  editing: [
    "splitLines",
    "buildHunks",
    "characterOffset",
    "adjustIndentation",
    "indent",
    "entityName",
  ],
  client: ["conversationHeading", "codeCaption", "describeRefinement", "activationLabel"],
  other: [],
} as const;
// Only a completed, all-green comparison can close a draft through this
// read-only channel. Failed attempts remain in the original receipt stream.
export const improvementReplaySchema = z
  .strictObject({
    total: count.min(1).max(1_000_000),
    baseline: count,
    passed: count,
    regressions: z.literal(0),
    decision: z.enum(["integrated", "alternative", "unchanged"]),
  })
  .refine(
    (r) =>
      r.passed === r.total &&
      (r.decision === "unchanged" ? r.baseline === r.total : r.baseline < r.total),
  );
export const improvementWorkSchema = z.strictObject({
  replay: improvementReplaySchema.optional(),
  thread: z
    .string()
    .regex(/^[a-f0-9]{20}$/)
    .optional(),
  target: z.enum(Object.values(improvementTargets).flat()).optional(),
  mode: z.enum(["fix", "feature"]).optional(),
  topic: z
    .enum(["caption-cr", "caption-crlf", "nonfinite-limit", "identifier-failure", "unicode-clip"])
    .optional(),
  hunks: count.max(1024).optional(),
  added: count.max(64000).optional(),
  removed: count.max(64000).optional(),
  // A matching inspected snapshot is distinct from passing behavior tests.
  checked: z.boolean().optional(),
  changed: z.boolean().optional(),
  // Local ordinal within the visible thread. Equal patches share an ordinal.
  variant: count.min(1).max(20).optional(),
  rejection: z
    .enum([
      "length",
      "envelope",
      "json",
      "shape",
      "keys",
      "field-type",
      "size",
      "control",
      "policy",
      "degenerate",
    ])
    .optional(),
});
export type ImprovementWork = z.infer<typeof improvementWorkSchema>;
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
    lane: lane.optional(),
    work: improvementWorkSchema.optional(),
    started: stamp,
    ended: stamp.nullable(),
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
    // Older receipts record execution only, never the test outcome.
    behavior: z.boolean().nullable(),
    behaviorResult: z.enum(["not-run", "passed", "failed", "unknown"]).optional(),
    review: z.enum(["pending", "approved", "rejected", "unknown"]).optional(),
    integration: z.enum(["integrated", "not-integrated", "unknown"]).optional(),
    scopeCategory: z
      .enum([
        "tool-unavailable",
        "invalid-arguments",
        "read-target",
        "symbol-target",
        "edit-target",
        "edit-action",
        "patch-format-or-headers",
        "role-or-arguments",
      ])
      .optional(),
    reason: z
      .enum(["syntax", "boundary", "behavior", "scope", "duplicate", "manual", "other"])
      .optional(),
  })
  .strict();
export type ImprovementRun = z.infer<typeof improvementRunSchema>;
export const improvementSchema = z
  .object({
    ...schedule,
    lane: lane.optional(),
    lanes: z
      .array(improvementLaneSchema)
      .max(improvementLaneIds.length)
      .refine((items) => new Set(items.map((item) => item.lane)).size === items.length)
      .optional(),
    missing: count.max(20).optional(),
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
