import { z } from "zod";
import { agentActivitySchema } from "./agent-activity.js";
import { chatAttachmentsSchema } from "./attachments.js";
import type { OutputReport, outputRejectionSchema } from "./context.js";
import { activationTraceSchema, executionProfileSchema } from "./recipes.js";
import type { RefinementReport } from "./refinement.js";
import type { QueuedPrompt, SessionControlState } from "./tools/controls.js";
import type { SubGoal } from "./tools/goals.js";

export * from "./agent-activity.js";
export * from "./attachments.js";
export * from "./context.js";
export * from "./draft.js";
export * from "./github-work.js";
export * from "./improvement.js";
export * from "./projects.js";
export * from "./recipes.js";
export * from "./refinement.js";
export * from "./task-center.js";
export * from "./tools/code-search.js";
export * from "./tools/controls.js";
export * from "./tools/git-workflow.js";
export * from "./tools/goals.js";
export * from "./tools/hygiene.js";
export * from "./tools/lsp-verify.js";
export * from "./tools/mutate.js";
export * from "./tools/reasoning.js";
export * from "./tools/terminal.js";
export * from "./work-board.js";
export * from "./workflow.js";

export const HARNESS_VERSION = "0.81.0" as const;

export const workflowModeSchema = z.enum(["PLAN", "ACT"]);
export type WorkflowMode = z.infer<typeof workflowModeSchema>;

export const sessionStatusSchema = z.enum(["RUNNING", "WAITING_APPROVAL", "COMPLETED", "FAILED"]);
export type SessionStatus = z.infer<typeof sessionStatusSchema>;

export const executionModeSchema = z.enum(["REMOTE_REPO", "VSCODE_LOCAL", "CHAT_ONLY"]);
export type ExecutionMode = z.infer<typeof executionModeSchema>;

export type ExecutionProfile = z.infer<typeof executionProfileSchema>;

export const permissionActionSchema = z.enum(["allow", "ask", "deny"]);
export type PermissionAction = z.infer<typeof permissionActionSchema>;

export const permissionRuleSchema = z
  .object({
    tool: z.string().trim().min(1).max(200),
    pattern: z.string().trim().min(1).max(500).optional(),
    action: permissionActionSchema,
    reason: z.string().trim().max(500).optional(),
  })
  .strict();
export type PermissionRule = z.infer<typeof permissionRuleSchema>;

export const taskStatusSchema = z.enum(["PENDING", "IN_PROGRESS", "BLOCKED", "DONE"]);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const agentRoleSchema = z.enum(["orchestrator", "explorer", "coder", "verifier", "custom"]);
export type AgentRole = z.infer<typeof agentRoleSchema>;

export const eventTypeSchema = z.enum([
  "SESSION_CREATED",
  "SESSION_REPOSITORY_ATTACHED",
  "SESSION_FORKED",
  "SESSION_ORGANIZED",
  "INTEGRATION_ACCESS_CHANGED",
  "AGENT_RECIPE_SAVED",
  "AGENT_RECIPE_DELETED",
  "AGENT_RECIPE_APPLIED",
  "PLUGIN_ROUTE_EVALUATED",
  "PLUGIN_TOOL_REQUESTED",
  "PLUGIN_TOOL_STARTED",
  "WORK_AGENT_COMPOSED",
  "REVIEW_COMMENTED",
  "SESSION_CHAT",
  "SESSION_CANCELLED",
  "SESSION_PAUSED",
  "SESSION_RESUMED",
  "MODEL_REQUESTED",
  "MODEL_RESPONSE_REJECTED",
  "PLAN_CREATED",
  "PLAN_APPROVED",
  "PLAN_REJECTED",
  "GOAL_CREATED",
  "GOAL_REVISED",
  "GOAL_REVISION_PROPOSED",
  "GOAL_VERIFIED",
  "GOAL_VERIFICATION_BLOCKED",
  "GOAL_SUPERSEDED",
  "GOAL_OPTIONS_PROPOSED",
  "GOAL_OPTIONS_APPLIED",
  "GOAL_OPTIONS_DEFERRED",
  "REASONING_CHECKPOINT",
  "REASONING_ASSISTED",
  "PROMPT_QUEUED",
  "PROMPT_DEQUEUED",
  "THINKING_UPDATED",
  "ANSWER_NOW_REQUESTED",
  "TASK_RETRIED",
  "ULTRACODE_ENABLED",
  "APPROVAL_REQUESTED",
  "APPROVAL_RESOLVED",
  "USER_STEERED",
  "MODE_CHANGED",
  "TOOL_PROPOSED",
  "TOOL_RESULT",
  "HOOK_RESULT",
  "CHECKPOINT_CREATED",
  "CHECKPOINT_RESTORED",
  "TASK_UPDATED",
  "WORKFLOW_GATE",
  "WORKFLOW_NOTE",
  "WORKFLOW_RECEIPT",
  "WORKFLOW_HANDOFF_REJECTED",
  "TASK_CLAIMED",
  "SUBAGENT_DISPATCHED",
  "SUBAGENT_RESULT",
  "KERNEL_FAILURE",
  "PLUGIN_TOOL_SUCCEEDED",
  "REPAIR_ATTEMPTED",
  "ESCALATED",
  "CONTEXT_PROJECTED",
  "CONTEXT_USAGE_PLANNED",
  "CONTEXT_POLICY_CHANGED",
  "CONTEXT_SUMMARY_STATUS",
  "CONTEXT_COMPACT_REQUESTED",
  "CONTEXT_COMPACT_SKIPPED",
  "WORKTREE_GC",
  "LEASE_RENEWED",
  "AGENT_RECOVERED",
  "TASK_EFFECT_STARTED",
  "TASK_COMMIT_INTENT",
  "HARNESS2_TRIAL",
  "HARNESS2_ADOPTED",
  "EVOLUTION_PROPOSED",
  "EVOLUTION_REPLAYED",
  "EVOLUTION_ACCEPTED",
  "NODE_ACTIVITY",
  "PR_PUSH_APPROVED",
  "PR_CREATED",
  "BUDGET_EXCEEDED",
  "COMPLETED",
  "FAILED",
]);
export type EventType = z.infer<typeof eventTypeSchema>;

export function affectsTaskRoute(type: EventType): boolean {
  return /^(?:PLAN_|WORKFLOW_|TASK_|SUBAGENT_|PLUGIN_TOOL_|KERNEL_FAILURE$|MODEL_RESPONSE_REJECTED$|REPAIR_ATTEMPTED$|CHECKPOINT_|MODE_CHANGED$|COMPLETED$|FAILED$|ESCALATED$|BUDGET_EXCEEDED$|SESSION_(?:REPOSITORY_ATTACHED|CANCELLED|RESUMED|PAUSED)$|AGENT_RECOVERED$)/.test(
    type,
  );
}

export function affectsWorkspaceControls(type: EventType): boolean {
  return /^(?:APPROVAL_|GOAL_|PROMPT_|EVOLUTION_|HARNESS2_|NODE_ACTIVITY$|SESSION_(?:PAUSED|RESUMED|CANCELLED)$|THINKING_UPDATED$|ANSWER_NOW_REQUESTED$|ULTRACODE_ENABLED$|TASK_RETRIED$)/.test(
    type,
  );
}

export type WorkspaceWorkbench = {
  refinement?: RefinementReport | null;
  controls: SessionControlState;
  nodes: number;
  approvals: { id: string; tool: string; summary: string }[];
  goals: SubGoal[] | null;
  goalVerifiers: string[];
  queue: QueuedPrompt[];
  proposals: Pick<EvolutionProposal, "id" | "title" | "status">[];
};

// Ephemeral counts for the selected conversation. The IDE never sends its remote host name.
export const ideLocationSchema = z.enum(["local", "remote"]);
export const idePresenceSchema = z
  .strictObject({
    viewers: z.number().int().nonnegative(),
    remoteViewers: z.number().int().nonnegative(),
    node: ideLocationSchema.nullable(),
  })
  .refine(
    ({ viewers, remoteViewers, node }) =>
      remoteViewers <= viewers &&
      (node !== "remote" || remoteViewers > 0) &&
      (node !== "local" || viewers > remoteViewers),
  );
export type IdePresence = z.infer<typeof idePresenceSchema>;

export type WorkspaceUpdates = {
  ide?: IdePresence;
  output?: OutputReport | null;
  tasks?: boolean;
  projectCatalog?: boolean;
  improvementAvailable?: boolean;
  catalog: boolean;
  project: boolean;
  review: boolean;
  messages: boolean;
  route: boolean;
  operations: boolean;
};

export type DiagnosticEvent = {
  seq: number;
  createdAt: number;
  eventType: EventType;
  sourceClient: string;
};
export type WorkspaceDiagnostics = {
  events: DiagnosticEvent[];
  terminal: { stream: "stdout" | "stderr"; bytes: number; timestamp: number }[];
};

export const planTaskSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().trim().min(1).max(200),
    verification: z.string().trim().min(1).max(500),
    dependencies: z.array(z.string().uuid()).max(99).optional(),
  })
  .strict();
export type PlanTask = z.infer<typeof planTaskSchema>;

export const planSpecSchema = z
  .object({
    objective: z.string().trim().min(1).max(4_000),
    summary: z.string().trim().min(1).max(8_000),
    tasks: z.array(planTaskSchema).min(1).max(100),
  })
  .strict()
  .superRefine(({ tasks }, ctx) => {
    const graph = new Map(tasks.map((t) => [t.id, t.dependencies ?? []]));
    const active = new Set<string>(),
      done = new Set<string>();
    function valid(id: string): boolean {
      if (done.has(id)) return true;
      const deps = graph.get(id);
      if (!deps || active.has(id) || deps.length !== new Set(deps).size) return false;
      active.add(id);
      if (!deps.every(valid)) return false;
      active.delete(id);
      done.add(id);
      return true;
    }
    if (graph.size !== tasks.length || !tasks.every((t) => valid(t.id)))
      ctx.addIssue({
        code: "custom",
        path: ["tasks"],
        message: "Task IDs and dependencies must be unique and form a closed acyclic graph",
      });
  });
export type PlanSpec = z.infer<typeof planSpecSchema>;

const branchSequence = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER - 1);
export const branchFromSchema = z.strictObject({
  sessionId: z.string().uuid(),
  sourceSeq: branchSequence,
});
export const branchSessionRequestSchema = z.strictObject({
  sourceSeq: branchSequence,
  action: z.enum(["branch", "edit", "regenerate"]),
  requestId: z.string().uuid(),
});
export type BranchSessionRequest = z.infer<typeof branchSessionRequestSchema>;
export const sessionBranchSchema = branchSessionRequestSchema.omit({ requestId: true }).extend({
  sessionId: z.string().uuid(),
  sourceSessionId: z.string().uuid(),
  draft: z.string().max(16_000),
});
export type SessionBranch = z.infer<typeof sessionBranchSchema>;

export const sessionSchema = z
  .object({
    id: z.string().uuid(),
    externalChatId: z.string().min(1).max(500).nullable(),
    title: z.string().optional(),
    archived: z.boolean().optional(),
    branchFrom: branchFromSchema.optional(),
    repoId: z.string(),
    repoPath: z.string(),
    worktreePath: z.string(),
    executionMode: executionModeSchema,
    workflowMode: workflowModeSchema,
    harnessVersion: z.string(),
    status: sessionStatusSchema,
    version: z.number().int().nonnegative(),
    plan: planSpecSchema.nullable(),
    lastError: z.string().nullable(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();
export type Session = z.infer<typeof sessionSchema>;

export const workspaceSessionSchema = sessionSchema.extend({
  pendingToolApprovals: z.number().int().nonnegative().optional(),
});
export type WorkspaceSession = z.infer<typeof workspaceSessionSchema>;

export const maxSessionTitleLength = 120;
const sessionTitleSchema = z
  .string()
  .refine(
    (value) => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value),
    "Expected a single-line title",
  )
  .trim()
  .max(maxSessionTitleLength);
export const organizeSessionRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("rename"), title: sessionTitleSchema }),
  z.strictObject({ action: z.literal("archive") }),
  z.strictObject({ action: z.literal("restore") }),
]);
export type OrganizeSessionRequest = z.infer<typeof organizeSessionRequestSchema>;
// The mutation returns only the custom title. A cleared title falls back to
// the first user turn or the client's usual plan/repository label in lists.
export const sessionOrganizationSchema = z.strictObject({
  sessionId: z.string().uuid(),
  title: sessionTitleSchema.min(1).nullable(),
  archived: z.boolean(),
});
export type SessionOrganization = z.infer<typeof sessionOrganizationSchema>;

export const conversationListItemSchema = sessionSchema
  .pick({ id: true, repoId: true, workflowMode: true, status: true, archived: true })
  .extend({ title: z.string(), pendingToolApprovals: z.number().int().nonnegative().optional() });
export type ConversationListItem = z.infer<typeof conversationListItemSchema>;
export const conversationCatalogSchema = z.array(conversationListItemSchema);
export const conversationCatalogChanged = "session.catalog.changed";

export const eventSchema = z
  .object({
    seq: z.number().int().positive(),
    sessionId: z.string().uuid(),
    sessionSeq: z.number().int().positive(),
    agentRunId: z.string().uuid(),
    sourceClient: z.enum(["OPEN_WEBUI", "WEB", "VSCODE", "ACP", "SYSTEM"]),
    eventType: eventTypeSchema,
    checkpointSha: z
      .string()
      .regex(/^[0-9a-f]{40,64}$/)
      .nullable(),
    payload: z.record(z.string(), z.unknown()),
    payloadSha256: z.string().regex(/^[0-9a-f]{64}$/),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type EventRecord = z.infer<typeof eventSchema>;

export const taskSchema = z
  .object({
    id: z.string().uuid(),
    sessionId: z.string().uuid(),
    assignedRunId: z.string().uuid().nullable(),
    title: z.string(),
    status: taskStatusSchema,
    artifact: z.record(z.string(), z.unknown()).nullable(),
    attempt: z.number().int().nonnegative(),
    error: z.string().nullable(),
    dependencies: z.array(z.string().uuid()),
    leaseExpiresAt: z.number().int().nonnegative().nullable(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();
export type TaskRecord = z.infer<typeof taskSchema>;

export const agentRunSchema = z
  .object({
    id: z.string().uuid(),
    sessionId: z.string().uuid(),
    parentRunId: z.string().uuid().nullable(),
    role: agentRoleSchema,
    worktreePath: z.string().nullable(),
    modelId: z.string(),
    promptTokens: z.number().int().nonnegative(),
    cachedTokens: z.number().int().nonnegative(),
    completionTokens: z.number().int().nonnegative(),
    wallTimeMs: z.number().int().nonnegative(),
    status: z.enum(["running", "completed", "failed"]),
    leaseExpiresAt: z.number().int().nonnegative().nullable(),
    lastHeartbeatAt: z.number().int().nonnegative().nullable(),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type AgentRunRecord = z.infer<typeof agentRunSchema>;

export const taskRouteSchema = z
  .object({
    planSeq: z.number().int().positive().optional(),
    sessionId: z.string().uuid(),
    workflowMode: workflowModeSchema,
    status: sessionStatusSchema,
    objective: z.string().nullable(),
    steps: z.array(
      z
        .object({
          id: z.string().uuid(),
          title: z.string(),
          status: taskStatusSchema,
          verification: z.string().nullable(),
          dependencies: z.array(z.string().uuid()),
          assignedRunId: z.string().uuid().nullable(),
          attempt: z.number().int().nonnegative(),
          error: z.string().nullable(),
        })
        .strict(),
    ),
    agentRuns: z.array(agentRunSchema),
    agentActivity: agentActivitySchema.optional(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();
export type TaskRoute = z.infer<typeof taskRouteSchema>;

export const sessionMessageRequestSchema = z
  .object({
    content: z.string().trim().min(1).max(16_000),
    messageId: z.string().uuid().optional(),
    chatOnly: z.literal(true).optional(),
    attachments: chatAttachmentsSchema.optional(),
  })
  .strict();

export const sideChatKeySchema = z
  .object({
    sessionId: z.string().uuid(),
    sideId: z.string().uuid(),
  })
  .strict();
export const sideChatSummarySchema = sideChatKeySchema.extend({ title: z.string() });
export type SideChatSummary = z.infer<typeof sideChatSummarySchema>;
export const ideCatalogSchema = z.object({
  sessions: conversationCatalogSchema,
  sideChats: z.array(sideChatSummarySchema),
});
const sideChatAnchorSchema = sideChatKeySchema.extend({
  sourceSeq: z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER - 1),
  excerpt: z.string().max(4000),
});
export const sideChatRequestSchema = sideChatAnchorSchema.extend({
  messageId: z.string().uuid(),
  content: sessionMessageRequestSchema.shape.content,
  previousTurns: z.number().int().nonnegative(),
});
export type SideChatRequest = z.infer<typeof sideChatRequestSchema>;
export const sideChatSchema = sideChatAnchorSchema.extend({
  turns: z.array(
    z.object({ messageId: z.string().uuid(), question: z.string(), answer: z.string() }),
  ),
});
export type SideChat = z.infer<typeof sideChatSchema>;

export const reviewAnchorSchema = z
  .object({
    sha: z.string().regex(/^[0-9a-f]{40,64}$/),
    file: z.string().min(1).max(4096),
    side: z.enum(["old", "new"]),
    line: z.number().int().positive(),
  })
  .strict();
export const reviewCommentSchema = reviewAnchorSchema.extend({
  endLine: z.number().int().positive().optional(),
  content: z.string().trim().min(1).max(4000),
});
export type ReviewComment = z.infer<typeof reviewCommentSchema>;
export type CheckpointNote = ReviewComment & { seq: number };
export function reviewSpan(note: Pick<ReviewComment, "line" | "endLine">) {
  return note.endLine && note.endLine !== note.line
    ? note.line + "–" + note.endLine
    : String(note.line);
}

/** The Web preview, limit check and server receipt use the exact same bytes. */
export function formatReviewNotes(sha: string, notes: readonly ReviewComment[]) {
  const entries = notes.map(
    (note) => `${JSON.stringify(note.file)} (${note.side} ${reviewSpan(note)})\n${note.content}`,
  );
  return `Checkpoint ${sha}\n\n${entries.join("\n\n")}`;
}

export type ReviewLine = { text: string; old: number | null; new: number | null };
export type CheckpointReview = {
  sha: string;
  files: string[];
  lines: ReviewLine[];
  comments: ReviewComment[];
  notes?: CheckpointNote[];
};

/** Only allow a contiguous span on one side of a single diff hunk. */
export function reviewRangeEnds(lines: ReviewLine[], side: "old" | "new", start: number) {
  const ends: number[] = [];
  for (const row of lines) {
    const line = row[side];
    if (!ends.length && line !== start) continue;
    // A replacement can show deletions before additions. Only a hunk
    // boundary (neither side numbered) breaks an otherwise adjacent span.
    if (line === null && (row.old !== null || row.new !== null)) continue;
    if (line !== start + ends.length) break;
    ends.push(line);
  }
  return ends;
}
export const checkpointReviewRequestSchema = reviewAnchorSchema
  .pick({ sha: true })
  .extend({ file: reviewAnchorSchema.shape.file.optional() });
export const checkpointDocumentsSchema = z
  .object({ before: z.string(), after: z.string() })
  .strict();
export type CheckpointDocuments = z.infer<typeof checkpointDocumentsSchema>;

export const checkpointSchema = z
  .object({
    id: z.string().uuid(),
    sessionId: z.string().uuid(),
    sha: z.string().regex(/^[0-9a-f]{40,64}$/),
    parentSha: z.string().regex(/^[0-9a-f]{40,64}$/),
    treeSha: z.string().regex(/^[0-9a-f]{40,64}$/),
    label: z.string(),
    eventSeq: z.number().int().positive().nullable(),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type CheckpointRecord = z.infer<typeof checkpointSchema>;

export const commandResultSchema = z
  .object({
    argv: z.array(z.string()),
    exitCode: z.number().int(),
    stdout: z.string(),
    stderr: z.string(),
    timedOut: z.boolean(),
  })
  .strict();
export type CommandResult = z.infer<typeof commandResultSchema>;

export const hookRunResultSchema = z
  .object({
    command: z.string(),
    matched: z.boolean(),
    result: commandResultSchema.nullable(),
  })
  .strict();
export type HookRunResult = z.infer<typeof hookRunResultSchema>;

export const toolResultSchema = z
  .object({
    toolCallId: z.string().uuid(),
    ok: z.boolean(),
    beforeCheckpointSha: z
      .string()
      .regex(/^[0-9a-f]{40,64}$/)
      .nullable(),
    afterCheckpointSha: z
      .string()
      .regex(/^[0-9a-f]{40,64}$/)
      .nullable(),
    hooks: z.array(hookRunResultSchema),
    error: z.string().nullable(),
    resumed: z.boolean(),
  })
  .strict();
export type ToolResult = z.infer<typeof toolResultSchema>;

export const mutationResultSchema = z
  .object({
    toolResult: toolResultSchema.nullable(),
    introducedDiagnostics: z.array(
      z
        .object({
          file: z.string(),
          line: z.number().int(),
          character: z.number().int(),
          message: z.string(),
          category: z.enum(["error", "warning", "suggestion", "message"]),
          code: z.number().int(),
        })
        .strict(),
    ),
    files: z.array(z.string()),
    dryRun: z.boolean(),
    preview: z.string().optional(),
  })
  .strict();
export type MutationResult = z.infer<typeof mutationResultSchema>;

export const lspRefactorResultSchema = z
  .object({
    toolResult: toolResultSchema,
    title: z.string(),
    files: z.array(z.string()),
    changes: z.number().int().nonnegative(),
    introducedDiagnostics: mutationResultSchema.shape.introducedDiagnostics,
  })
  .strict();
export type LspRefactorApiResult = z.infer<typeof lspRefactorResultSchema>;

const harness2Overrides = z.strictObject({
  mode: z.enum(["sequential", "parallel"]),
  k: z.int().min(1).max(3),
  seed: z.int().min(0).max(2147483647),
});
export const harness2OptionsSchema = z.strictObject({
  mode: harness2Overrides.shape.mode.default("sequential"),
  k: harness2Overrides.shape.k.default(1),
  seed: harness2Overrides.shape.seed.default(0),
});
export type Harness2Options = z.infer<typeof harness2OptionsSchema>;
export const actRequestSchema = z
  .strictObject({
    profile: executionProfileSchema.optional(),
    harness2: harness2Overrides.partial().optional(),
  })
  .refine((input) => input.harness2 === undefined || input.profile === "harness2", {
    message: "Harness² options require the harness2 execution profile",
  });
export type ActRequest = z.infer<typeof actRequestSchema>;

export const forkSessionRequestSchema = z
  .object({
    checkpointSha: z
      .string()
      .regex(/^[0-9a-f]{7,64}$/)
      .optional(),
  })
  .strict();
export type ForkSessionRequest = z.infer<typeof forkSessionRequestSchema>;

export const multiAgentResultSchema = z
  .object({
    sessionId: z.string().uuid(),
    completedTaskIds: z.array(z.string().uuid()),
    blockedTaskIds: z.array(z.string().uuid()),
    candidatesTried: z.number().int().nonnegative(),
    profile: executionProfileSchema.optional(),
    repairRounds: z.number().int().nonnegative().optional(),
    escalations: z.number().int().nonnegative().optional(),
  })
  .strict();
export type MultiAgentResult = z.infer<typeof multiAgentResultSchema>;

export const toolGroupSchema = z.enum(["filesystem", "git", "shell", "lsp", "mcp", "search"]);
export type ToolGroup = z.infer<typeof toolGroupSchema>;

export const agentDefinitionSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    role: agentRoleSchema,
    description: z.string().trim().min(1).max(2_000),
    toolGroups: z.array(toolGroupSchema).max(6),
    toolNames: z.array(z.string().min(1)).max(32).default([]),
    modelRoute: z.string().trim().min(1).max(200),
    systemPrompt: z.string().trim().min(1).max(20_000),
    maxParallel: z.number().int().positive().max(32).default(1),
    bestOfN: z.number().int().positive().max(16).default(1),
  })
  .strict();
export type AgentDefinition = z.infer<typeof agentDefinitionSchema>;

export const maxSteeringLength = 20_000;
export const steeringMessageSchema = z
  .object({
    id: z.string().uuid(),
    sessionId: z.string().uuid(),
    sourceClient: z.enum(["OPEN_WEBUI", "WEB", "VSCODE", "SYSTEM"]),
    content: z.string().trim().min(1).max(maxSteeringLength),
    consumedAt: z.number().int().nonnegative().nullable(),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type SteeringMessage = z.infer<typeof steeringMessageSchema>;

export const steeringRequestSchema = z
  .object({
    content: z.string().trim().min(1).max(maxSteeringLength),
    sourceClient: z.enum(["OPEN_WEBUI", "WEB", "VSCODE", "SYSTEM"]).default("SYSTEM"),
  })
  .strict();

export const reviewBatchSchema = z
  .object({
    requestId: z.string().uuid(),
    sha: reviewAnchorSchema.shape.sha,
    noteSeqs: z
      .array(z.number().int().positive())
      .min(1)
      .max(maxSteeringLength)
      .refine((ids) => ids.every((id, i) => id > (ids[i - 1] ?? 0))),
  })
  .strict();
export type ReviewBatch = z.infer<typeof reviewBatchSchema>;

// Only checkpoint review over HTTP accepts a batch receipt. Keep session.steer strict.
export const webSteeringRequestSchema = z.union([
  steeringRequestSchema,
  steeringRequestSchema.extend({ sourceClient: z.literal("WEB"), reviewBatch: reviewBatchSchema }),
]);

export const toolRequestSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().min(1).max(200),
    group: toolGroupSchema,
    arguments: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
export type ToolRequest = z.infer<typeof toolRequestSchema>;

export const kernelStepSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("tool"),
      call: toolRequestSchema,
      calls: z.array(toolRequestSchema).min(1).max(8).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("final"),
      content: z.string(),
      artifact: z.record(z.string(), z.unknown()).nullable().default(null),
    })
    .strict(),
]);
export type KernelStep = z.infer<typeof kernelStepSchema>;

export type ModelResponseRejection = {
  attempt: number;
  limit: number;
} & (
  | { kind: "unknown-tool" }
  | { kind: "invalid-response"; reason?: "text-tool" }
  | z.infer<typeof outputRejectionSchema>
);

// A failed attempt can be followed by a successful step in the same run.
// Deliberately exclude tool arguments, model output and arbitrary exception text.
export type KernelFailure = {
  kind:
    | "tool-error"
    | "unavailable"
    | "repeat-blocked"
    | "step-limit"
    | "model-error"
    | "invalid-step"
    | "aborted"
    | "before-step";
  step: number;
  limit: number;
  tool: string | null;
  priorFailures: number;
  code?:
    | "ENOENT"
    | "EACCES"
    | "ETIMEDOUT"
    | "ZodError"
    | "PolicyViolationError"
    | "CheckpointError"
    | "HookError"
    | "ModelError";
};

export const jsonRpcRequestSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: z.union([z.string(), z.number()]),
    method: z.string().min(1),
    params: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
export type JsonRpcRequest = z.infer<typeof jsonRpcRequestSchema>;

export const jsonRpcResponseSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: z.union([z.string(), z.number()]),
    result: z.unknown().optional(),
    error: z
      .object({
        code: z.number().int(),
        message: z.string(),
        data: z.unknown().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type JsonRpcResponse = z.infer<typeof jsonRpcResponseSchema>;

export const ideQuerySchema = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.literal("getDiagnostics"),
      uri: z.string().optional(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("getDefinition"),
      uri: z.string(),
      line: z.number().int().nonnegative(),
      character: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("findReferences"),
      uri: z.string(),
      line: z.number().int().nonnegative(),
      character: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("hoverType"),
      uri: z.string(),
      line: z.number().int().nonnegative(),
      character: z.number().int().nonnegative(),
    })
    .strict(),
]);
export type IdeQuery = z.infer<typeof ideQuerySchema>;

export const evolutionMetricSchema = z
  .object({
    passRate: z.number().min(0).max(1),
    averageWallTimeMs: z.number().nonnegative(),
    cacheHitRate: z.number().min(0).max(1),
    sampleCount: z.number().int().nonnegative(),
    repairAttempts: z.number().int().nonnegative().optional(),
    escalations: z.number().int().nonnegative().optional(),
    compactions: z.number().int().nonnegative().optional(),
    averageTokensPerRun: z.number().nonnegative().optional(),
  })
  .strict();
export type EvolutionMetrics = z.infer<typeof evolutionMetricSchema>;

export const evolutionProposalSchema = z
  .object({
    id: z.string().uuid(),
    sessionId: z.string().uuid().nullable(),
    title: z.string().min(1).max(200),
    baselineManifest: z.record(z.string(), z.unknown()),
    proposedManifest: z.record(z.string(), z.unknown()),
    rationale: z.string().min(1).max(8_000),
    metrics: evolutionMetricSchema,
    status: z.enum(["proposed", "replaying", "verified", "rejected", "applied"]),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();
export type EvolutionProposal = z.infer<typeof evolutionProposalSchema>;

export const evolutionReplaySchema = z
  .object({
    id: z.string().uuid(),
    proposalId: z.string().uuid(),
    sessionId: z.string().uuid().nullable(),
    baselineResult: z
      .object({
        ok: z.boolean(),
        wallTimeMs: z.number().int().nonnegative(),
        error: z.string().nullable(),
      })
      .strict(),
    candidateResult: z
      .object({
        ok: z.boolean(),
        wallTimeMs: z.number().int().nonnegative(),
        error: z.string().nullable(),
      })
      .strict(),
    passed: z.boolean(),
    wallTimeMs: z.number().int().nonnegative(),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type EvolutionReplay = z.infer<typeof evolutionReplaySchema>;

export const openAiMessageSchema = z
  .object({
    role: z.enum(["system", "user", "assistant", "tool"]),
    content: z.string().min(0).nullable(),
  })
  .passthrough();

export const chatCompletionRequestSchema = z
  .object({
    model: z.string().min(1),
    messages: z.array(openAiMessageSchema).min(1),
    stream: z.boolean().default(false),
    chat_id: z.string().min(1).max(500).optional(),
    user: z.string().min(1).max(500).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    temperature: z.number().min(0).max(2).optional(),
  })
  .passthrough();
export type ChatCompletionRequest = z.infer<typeof chatCompletionRequestSchema>;

export const rpcMethodSchema = z.enum([
  "session.list",
  "session.create",
  "session.plan",
  "session.act",
  "session.attach",
  "session.review",
  "session.refinement",
  "session.checkpoints",
  "session.chat",
  "session.catalog",
  "session.organize",
  "workspace.tasks",
  "plugins.inspect",
  "plugins.recipes",
  "plugins.assembly",
  "workflow.board",
  "session.sideChat.get",
  "session.sideChat.ask",
  "web.pair.approve",
  "project.github.review",
  "project.github.decide",
  "session.set_mode",
  "session.steer",
  "session.sync_to_node",
  "checkpoint.restore",
  "approval.resolve",
  "node.register",
  "node.activity",
  "node.ide_query",
  "node.lsp_refactor",
  "node.apply_patch",
  "node.exec_sandbox",
]);

export const pluginDiagnosticSchema = z
  .object({
    severity: z.enum(["warning", "error"]),
    component: z.enum(["plugin", "skills", "mcp", "extension"]),
    code: z.string(),
    path: z.string().optional(),
    message: z.string(),
  })
  .strict();

// Public capabilities only. Do not return filesystem locations, prompts, or tool payloads.
export const pluginInspectionRequestSchema = z
  .object({ objective: z.string().max(2000).optional() })
  .strict();
export const pluginInspectionSchema = z
  .object({
    plugins: z.array(
      z.object({
        name: z.string(),
        version: z.string().nullable(),
        skills: z.number().int().nonnegative(),
        mcp: z.number().int().nonnegative(),
      }),
    ),
    tools: z.array(
      z.object({
        name: z.string(),
        owners: z.array(z.string()),
        registered: z.boolean(),
        group: toolGroupSchema.nullable(),
        readOnly: z.boolean().nullable(),
      }),
    ),
    agents: z.array(
      z.object({
        name: z.string(),
        role: agentRoleSchema,
        provider: z.string().optional(),
        eligible: z.array(z.string()),
        selected: z.array(z.string()),
        blocked: z.array(
          z.object({ name: z.string(), reason: z.enum(["group", "role", "missing", "session"]) }),
        ),
      }),
    ),
    issues: z.array(
      z.object({ code: z.string(), target: z.string(), owner: z.string().nullable() }),
    ),
  })
  .strict();
export type PluginInspection = z.infer<typeof pluginInspectionSchema>;

// Paired browser projections intentionally exclude paths, endpoint settings,
// hook commands, skill bodies, tool schemas and credentials.
const integrationName = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/);
const integrationServer = z
  .string()
  .min(1)
  .max(257)
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)?$/);
export const integrationQuerySchema = z.strictObject({ sessionId: z.string().uuid().optional() });
export const integrationActionSchema = z.discriminatedUnion("action", [
  integrationQuerySchema.extend({ action: z.literal("preview"), objective: z.string().max(2000) }),
  integrationQuerySchema.extend({
    action: z.literal("check-mcp"),
    id: integrationServer,
    approved: z.literal(true),
  }),
  z.strictObject({
    action: z.literal("activate-skill"),
    sessionId: z.string().uuid(),
    name: integrationName,
    source: integrationName,
    approved: z.literal(true),
  }),
  z.strictObject({
    action: z.literal("set-plugin"),
    sessionId: z.string().uuid(),
    name: integrationName,
    enabled: z.boolean(),
    approved: z.literal(true),
  }),
  z.strictObject({
    action: z.literal("set-mcp"),
    sessionId: z.string().uuid(),
    id: integrationServer,
    enabled: z.boolean(),
    approved: z.literal(true),
  }),
]);
export type IntegrationAction = z.infer<typeof integrationActionSchema>;
const tally = z.number().int().nonnegative();
// One entry per submission to the model interface, including retries in the same
// kernel step. Older route snapshots have no step or per-tool call accounting.
export const assemblyQuerySchema = z.strictObject({
  sessionId: z.string().uuid(),
  role: agentRoleSchema.optional(),
  before: z.int().positive().optional(),
});
export type AssemblyQuery = z.infer<typeof assemblyQuerySchema>;
export const assemblyExclusionSchema = z.enum([
  "idle",
  "disabled",
  "revoked",
  "role",
  "intent",
  "negative",
  "minimal",
  "phase",
  "limited",
]);
export type AssemblyExclusion = z.infer<typeof assemblyExclusionSchema>;
export const assemblyPageSize = 12;
export const assemblyHistorySchema = z.strictObject({
  sessionId: z.string().uuid(),
  before: z.int().positive().nullable(),
  rounds: z
    .array(
      z.strictObject({
        seq: z.int().positive(),
        agentRunId: z.string().uuid(),
        role: agentRoleSchema,
        step: z.int().positive().nullable(),
        recipeRevision: z.int().positive().nullable(),
        configurationRevision: z.int().positive().nullable(),
        limit: z.int().positive().nullable(),
        status: agentRunSchema.shape.status,
        verification: z.enum(["approved", "rejected", "unknown"]),
        unavailable: tally,
        tools: z
          .array(
            z.strictObject({
              name: integrationName,
              available: z.boolean(),
              selected: z.boolean(),
              submitted: z.boolean(),
              excluded: assemblyExclusionSchema.optional(),
              requested: tally,
              started: tally,
              returned: tally,
              failed: tally,
              blocked: tally,
              revoked: z.literal(true).optional(),
            }),
          )
          .max(128),
      }),
    )
    .max(assemblyPageSize),
});
export type AssemblyHistory = z.infer<typeof assemblyHistorySchema>;
export type AssemblyRound = AssemblyHistory["rounds"][number];
export const assemblySchema = z.strictObject({
  previews: z
    .array(z.strictObject({ agent: integrationName, trace: activationTraceSchema }))
    .optional(),
  recent: z
    .array(
      z.strictObject({
        role: agentRoleSchema,
        seq: z.int().positive(),
        trace: activationTraceSchema,
      }),
    )
    .optional(),
  blocks: z.array(
    z.strictObject({
      name: integrationName,
      layer: z.enum(["core", "guard", "extension"]),
      maturity: z.enum([
        "prototype",
        "experimental",
        "candidate",
        "stable",
        "deprecated",
        "archived",
        "unknown",
      ]),
      interfaces: z.array(
        z.enum([
          "agent",
          "codec",
          "context",
          "skill",
          "mcp",
          "lsp",
          "review",
          "merge",
          "tool",
          "prompt",
        ]),
      ),
    }),
  ),
  attempts: z.array(
    z.strictObject({
      role: agentRoleSchema,
      tool: integrationName,
      returned: tally,
      failed: tally,
      blocked: tally,
    }),
  ),
  strategies: z.array(
    z.strictObject({
      role: agentRoleSchema,
      strategy: z.enum(["sliding", "brief", "batch", "adaptive"]),
      steps: tally,
      measured: tally,
      input: tally,
      cached: tally,
    }),
  ),
  recovered: tally,
  failures: tally,
  minimal: z.boolean(),
});
export type Assembly = z.infer<typeof assemblySchema>;

export const workspaceIntegrationsSchema = pluginInspectionSchema.extend({
  assembly: assemblySchema.optional(),
  sessionId: z.string().uuid().nullable(),
  canActivate: z.boolean(),
  modelRoutes: z.array(
    z.strictObject({
      agent: z.string(),
      route: z.string(),
      model: z.string().nullable(),
      fallback: z.boolean(),
    }),
  ),
  pluginControls: z.array(
    z.strictObject({ name: z.string(), enabled: z.boolean(), tools: z.array(z.string()) }),
  ),
  skills: z.array(
    z.strictObject({
      name: z.string(),
      source: z.string(),
      description: z.string(),
      pending: z.boolean(),
    }),
  ),
  mcp: z.array(
    z.strictObject({
      id: z.string(),
      plugin: z.string().nullable(),
      transport: z.enum(["stdio", "streamable-http", "sse"]),
      status: z.enum(["idle", "connected", "failed", "unsupported"]),
      enabled: z.boolean(),
      tools: z.array(z.string()),
    }),
  ),
  hooks: z.array(
    z.strictObject({
      phase: z.enum(["pre_tool_use", "post_tool_use", "on_stop"]),
      matcher: z.string(),
      builtIn: z.boolean(),
    }),
  ),
  hookStatus: z.enum(["no-project", "ready", "invalid"]),
});
export type WorkspaceIntegrations = z.infer<typeof workspaceIntegrationsSchema>;

export const installedPluginSchema = z
  .object({
    name: z.string(),
    version: z.string().nullable(),
    description: z.string().nullable(),
    root: z.string(),
    skills: z.array(z.string()),
    mcpServers: z.array(z.string()),
    tools: z.array(
      z
        .object({
          name: z.string(),
          group: toolGroupSchema,
          readOnly: z.boolean(),
          implementation: z.string(),
        })
        .strict(),
    ),
    diagnostics: z.array(pluginDiagnosticSchema),
  })
  .strict();
export type InstalledPlugin = z.infer<typeof installedPluginSchema>;

export const skillCatalogEntrySchema = z
  .object({
    name: z.string(),
    description: z.string(),
    plugin: z.string(),
    location: z.string(),
  })
  .strict();
export type SkillCatalogEntry = z.infer<typeof skillCatalogEntrySchema>;

export const activatedSkillSchema = z
  .object({
    name: z.string(),
    description: z.string(),
    plugin: z.string(),
    instructions: z.string(),
  })
  .strict();
export type ActivatedSkill = z.infer<typeof activatedSkillSchema>;

export const promptCatalogEntrySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    plugin: z.string(),
    path: z.string(),
  })
  .strict();
export type PromptCatalogEntry = z.infer<typeof promptCatalogEntrySchema>;

export const activatedPromptSchema = promptCatalogEntrySchema.extend({
  content: z.string(),
});
export type ActivatedPrompt = z.infer<typeof activatedPromptSchema>;

export const lspProviderCatalogSchema = z
  .object({
    id: z.string(),
    kind: z.enum(["vscode-node", "stdio"]),
    languages: z.array(z.string()),
    operations: z.array(z.enum(["getDiagnostics", "getDefinition", "findReferences", "hoverType"])),
    priority: z.number().int(),
  })
  .strict();
export type LspProviderCatalogEntry = z.infer<typeof lspProviderCatalogSchema>;

export const activateSkillRequestSchema = z
  .object({
    name: z.string().min(1).max(64),
    sessionId: z.string().uuid().optional(),
  })
  .strict();

export const activatePromptRequestSchema = z
  .object({
    id: z.string().min(1).max(200),
  })
  .strict();

export const attachRepositorySchema = z
  .object({ repoId: z.string().trim().min(1).max(500) })
  .strict();

export const workflowReuseSchema = z.strictObject({
  sessionId: z.string().uuid(),
  planSeq: z.number().int().positive(),
  requestId: z.string().uuid(),
});
export type WorkflowReuse = z.infer<typeof workflowReuseSchema>;
export const createSessionRequestSchema = z
  .object({
    repoId: attachRepositorySchema.shape.repoId.optional(),
    reuseWorkflow: workflowReuseSchema.optional(),
    externalChatId: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine(
    (r) => !r.reuseWorkflow || (!r.repoId && !r.externalChatId),
    "Workflow reuse selects its own project",
  );
export type CreateSessionRequest = z.infer<typeof createSessionRequestSchema>;

export const generatePlanRequestSchema = z
  .object({
    objective: z.string().trim().min(1).max(4_000),
  })
  .strict();

export const submitPlanRequestSchema = z.object({ plan: planSpecSchema }).strict();
export const approvalRequestSchema = z
  .object({ approved: z.boolean(), planSeq: z.number().int().positive() })
  .strict();
export const applyPatchRequestSchema = z
  .object({
    patch: z.string().min(1).max(1_000_000),
  })
  .strict();
export const restoreCheckpointRequestSchema = z
  .object({
    checkpointSha: z.string().regex(/^[0-9a-f]{40,64}$/),
  })
  .strict();
export const evolutionApplyRequestSchema = z
  .object({
    approved: z.literal(true),
  })
  .strict();
export const nodeExecRequestSchema = z
  .object({
    argv: z.array(z.string()).min(1).max(128),
  })
  .strict();
export const sessionParamsSchema = z.object({ sessionId: z.string().uuid() }).strict();
export const eventQuerySchema = z
  .object({
    afterSeq: z.coerce.number().int().nonnegative().default(0),
    limit: z.coerce.number().int().positive().max(1_000).default(500),
  })
  .strict();

export const PLAN_SPEC_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["objective", "summary", "tasks"],
  properties: {
    objective: { type: "string", minLength: 1, maxLength: 4_000 },
    summary: { type: "string", minLength: 1, maxLength: 8_000 },
    tasks: {
      type: "array",
      minItems: 1,
      maxItems: 100,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "title", "verification"],
        properties: {
          id: { type: "string", format: "uuid" },
          title: { type: "string", minLength: 1, maxLength: 200 },
          verification: { type: "string", minLength: 1, maxLength: 500 },
          dependencies: {
            type: "array",
            uniqueItems: true,
            maxItems: 99,
            items: { type: "string", format: "uuid" },
          },
        },
      },
    },
  },
} as const;
