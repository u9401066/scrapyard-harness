import {
  attachRepositorySchema,
  type CheckpointDocuments,
  type CheckpointReview,
  formatReviewNotes,
  type ReviewBatch,
  type ReviewLine,
  reviewCommentSchema,
  reviewRangeEnds,
  sessionMessageRequestSchema,
  sessionParamsSchema,
  sideChatKeySchema,
  sideChatRequestSchema,
  sideChatSchema,
  sideChatSummarySchema,
  type WorkspaceWorkbench,
} from "@scrapyard/protocol";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { isSensitiveFile } from "../code-search/workspace.js";
import { ModelError, StoreError, WorkflowConflictError } from "../errors.js";
import type { Services } from "../services.js";
import { projectRoot, publicId } from "./integration-guard.js";
import type { OpenAiCompatibilityGateway } from "./openai-gateway.js";
import type { JsonRpcHost } from "./rpc.js";
import { workspaceDiagnostics, workspaceUpdates } from "./workspace-updates.js";

const shaSchema = reviewCommentSchema.shape.sha;
const fileSchema = reviewCommentSchema.shape.file;

export function diffLines(patch: string) {
  const lines: ReviewLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  for (const text of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      lines.push({ text, old: null, new: null });
    } else if (lines.length && /^[ +-]/.test(text)) {
      lines.push({
        text,
        old: text.startsWith("+") ? null : oldLine++,
        new: text.startsWith("-") ? null : newLine++,
      });
    }
  }
  return lines;
}

// Only render regular blobs from immutable checkpoints owned by this session.
export async function review(
  services: Services,
  sessionId: string,
  sha: string,
  file?: string,
): Promise<CheckpointReview> {
  const checkpoint = services.store.getCheckpoint(sessionId, sha);
  const session = services.engine.getSession(sessionId);
  const diff = async (...args: string[]) => {
    const result = await services.backend.runCommand(session.repoPath, [
      "git",
      "--literal-pathspecs",
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      ...args,
      checkpoint.parentSha,
      checkpoint.sha,
      "--",
      ...(file ? [file] : []),
    ]);
    if (result.exitCode || result.stdout.endsWith("\n...[truncated]")) {
      throw new WorkflowConflictError(
        "Checkpoint diff unavailable or exceeds the review size limit",
      );
    }
    return result.stdout;
  };
  const files: string[] = [];
  const raw = (await diff("--raw", "-z")).split("\0");
  for (let index = 0; index + 1 < raw.length; index += 2) {
    const name = raw[index + 1];
    if (
      name &&
      /^:(?:100(?:644|755)|000000) (?:100(?:644|755)|000000) /.test(raw[index] ?? "") &&
      !isSensitiveFile(name) &&
      !/(?:^|\/)(?:id_(?:rsa|ed25519)|credentials)(?:$|\/)|\.(?:pem|key)$/i.test(name)
    ) {
      files.push(name);
    }
  }
  if (file && !files.includes(file))
    throw new WorkflowConflictError("File is unavailable in this checkpoint");
  return {
    sha,
    files,
    lines: file ? diffLines(await diff("--no-color", "--unified=3")) : [],
    comments: file
      ? services.store
          .reviewComments(sessionId, sha, file)
          .map((event) => reviewCommentSchema.parse(event.payload))
      : [],
  };
}

function reviewNotes(services: Services, sessionId: string, { sha, files }: CheckpointReview) {
  const allowed = new Set(files);
  return services.store
    .reviewComments(sessionId, sha)
    .map(({ seq, payload }) => ({ seq, ...reviewCommentSchema.parse(payload) }))
    .filter((note) => note.sha === sha && allowed.has(note.file));
}

export async function steerReview(
  services: Services,
  sessionId: string,
  content: string,
  batch: ReviewBatch,
) {
  // A retry can arrive after consumption, session closure or worktree removal.
  const prior = services.store.reviewBatchReceipt(sessionId, batch, content);
  if (prior) return prior;
  const snapshot = await review(services, sessionId, batch.sha);
  const requested = new Set(batch.noteSeqs);
  const notes = reviewNotes(services, sessionId, snapshot).filter((note) =>
    requested.has(note.seq),
  );
  if (notes.length !== requested.size || formatReviewNotes(batch.sha, notes) !== content) {
    throw new WorkflowConflictError("審查指引與所選 checkpoint 評論不符，請重新確認。");
  }
  return services.engine.steerReview(sessionId, content, batch);
}

// Check both sides against the same immutable, regular-file allowlist as the Web diff.
export async function checkpointDocuments(
  services: Services,
  sessionId: string,
  sha: string,
  file: string,
): Promise<CheckpointDocuments> {
  const { files } = await review(services, sessionId, sha);
  if (!files.includes(file))
    throw new WorkflowConflictError("File is unavailable in this checkpoint");
  const checkpoint = services.store.getCheckpoint(sessionId, sha);
  const repo = services.engine.getSession(sessionId).repoPath;
  async function read(revision: string) {
    const tree = await services.backend.runCommand(repo, [
      "git",
      "--literal-pathspecs",
      "ls-tree",
      "-z",
      revision,
      "--",
      file,
    ]);
    if (tree.exitCode) throw new WorkflowConflictError("Cannot read checkpoint tree");
    if (!tree.stdout) return "";
    const oid = /^100(?:644|755) blob ([a-f0-9]{40,64})\t/.exec(tree.stdout)?.[1];
    if (!oid) throw new WorkflowConflictError("Only regular text files can be compared");
    const size = await services.backend.runCommand(repo, ["git", "cat-file", "-s", oid]);
    if (size.exitCode || !/^\d+$/.test(size.stdout.trim()) || Number(size.stdout) > 128 * 1024)
      throw new WorkflowConflictError("File exceeds the editor diff size limit");
    const blob = await services.backend.runCommand(repo, ["git", "cat-file", "blob", oid]);
    if (
      blob.exitCode ||
      blob.stdout.includes("\0") ||
      Buffer.byteLength(blob.stdout) !== Number(size.stdout)
    )
      throw new WorkflowConflictError("File is binary or could not be read completely");
    return blob.stdout;
  }
  const [before, after] = await Promise.all([read(checkpoint.parentSha), read(sha)]);
  return { before, after };
}

export function registerWorkspaceRoutes(
  instance: FastifyInstance,
  services: Services,
  gateway: OpenAiCompatibilityGateway,
  rpc: JsonRpcHost,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const feeds = new Set<ReturnType<typeof workspaceUpdates>>();
  app.addHook("preClose", async () => {
    for (const feed of feeds) feed.end();
  });
  function stream(
    req: FastifyRequest,
    reply: FastifyReply,
    feed: ReturnType<typeof workspaceUpdates>,
  ) {
    feeds.add(feed);
    feed.once("close", () => feeds.delete(feed));
    req.raw.once("aborted", () => feed.destroy());
    reply.raw.once("close", () => feed.destroy());
    return reply
      .type("text/event-stream")
      .header("cache-control", "private, no-store, no-transform")
      .header("x-accel-buffering", "no")
      .send(feed);
  }
  app.post(
    "/v1/sessions/:sessionId/repository",
    { schema: { params: sessionParamsSchema, body: attachRepositorySchema } },
    (req) => services.engine.attachRepository(req.params.sessionId, req.body.repoId),
  );
  const sideChatPath = "/v1/sessions/:sessionId/side-chats";
  const sideChatParams = { params: sessionParamsSchema, querystring: z.strictObject({}) };
  app.get(
    sideChatPath,
    { schema: { ...sideChatParams, response: { 200: sideChatSummarySchema.array() } } },
    (req, reply) => {
      reply.header("cache-control", "private, no-store");
      services.store.getConversation(req.params.sessionId);
      return rpc.sideChats.list(req.params.sessionId);
    },
  );
  app.get(
    `${sideChatPath}/:sideId`,
    { schema: { ...sideChatParams, params: sideChatKeySchema, response: { 200: sideChatSchema } } },
    (req, reply) => {
      reply.header("cache-control", "private, no-store");
      const { sessionId, sideId } = req.params;
      services.store.getConversation(sessionId);
      const thread = rpc.sideChats.get(sessionId, sideId);
      if (!thread) throw new StoreError("Side chat was not found");
      return thread;
    },
  );
  app.post(
    sideChatPath,
    {
      schema: {
        ...sideChatParams,
        body: sideChatRequestSchema.omit({ sessionId: true }).strict(),
        response: { 200: sideChatSchema },
      },
    },
    async (req, reply) => {
      reply.header("cache-control", "private, no-store");
      services.store.getConversation(req.params.sessionId);
      try {
        return await rpc.askSideChat({ ...req.body, sessionId: req.params.sessionId });
      } catch (error) {
        if (error instanceof ModelError) throw new ModelError("Side chat answer unavailable");
        throw error;
      }
    },
  );
  app.get(
    "/v1/workspace/updates",
    { schema: { querystring: z.object({ sessionId: z.string().uuid().optional() }) } },
    (req, reply) => {
      if (req.query.sessionId) services.store.getConversation(req.query.sessionId);
      return stream(
        req,
        reply,
        workspaceUpdates(services.store, req.query.sessionId, services.improvement, rpc),
      );
    },
  );
  app.get(
    "/v1/sessions/:sessionId/diagnostics",
    { schema: { params: sessionParamsSchema } },
    (req, reply) => {
      const id = req.params.sessionId;
      services.store.getConversation(id);
      return stream(req, reply, workspaceDiagnostics(services.store, services.deltaBus, id));
    },
  );
  app.get(
    "/v1/sessions/:sessionId/refinement",
    { schema: { params: sessionParamsSchema } },
    (req) => services.store.refinementReport(req.params.sessionId),
  );
  app.get(
    "/v1/sessions/:sessionId/workbench",
    { schema: { params: sessionParamsSchema } },
    async (req) => {
      const id = req.params.sessionId;
      const session = services.engine.getSession(id);
      let goalVerifiers: string[] = [];
      if (services.goals && session.status !== "COMPLETED" && session.status !== "FAILED") {
        // A broken definition must not take away pause/stop controls.
        // Empty choices disable submission and show a dedicated warning.
        try {
          const dir = projectRoot(session, services.backend.worktreeRoot);
          if (dir) {
            const project = await services.agentDefinitions.loadProjectDefinitions(dir);
            goalVerifiers = services.agentDefinitions
              .list(project)
              .filter((d) => d.role === "verifier" && publicId(d.name))
              .map((d) => d.name);
          }
        } catch {
          req.log.warn("Project verifier inventory unavailable");
        }
      }
      return {
        goalVerifiers,
        refinement: services.store.refinementReport(id),
        controls: services.controls.getState(id),
        queue: services.controls.listQueue(id),
        goals: services.goals?.listGoals(id) ?? null,
        approvals: services.approvals
          .listPending(id)
          .map(({ id, tool, summary }) => ({ id, tool, summary })),
        nodes: rpc.listConnectedNodes(id).length,
        proposals: services.store
          .listEvolutionProposals(id)
          .map(({ id, title, status }) => ({ id, title, status })),
      } satisfies WorkspaceWorkbench;
    },
  );
  const proposalParams = sessionParamsSchema.extend({ proposalId: z.string().uuid() });
  function sessionProposal(id: string, proposal: string) {
    if (services.store.getEvolutionProposal(proposal).sessionId !== id)
      throw new WorkflowConflictError("Proposal does not belong to this session");
  }
  app.post(
    "/v1/sessions/:sessionId/evolution/:proposalId/replay",
    { schema: { params: proposalParams } },
    (req) => {
      sessionProposal(req.params.sessionId, req.params.proposalId);
      return services.metaHarness.shadowReplay(req.params.proposalId);
    },
  );
  app.post(
    "/v1/sessions/:sessionId/evolution/:proposalId/apply",
    { schema: { params: proposalParams, body: z.object({ approved: z.literal(true) }).strict() } },
    (req) => {
      sessionProposal(req.params.sessionId, req.params.proposalId);
      return services.metaHarness.apply(req.params.proposalId);
    },
  );
  app.get(
    "/v1/sessions/:sessionId/activity",
    {
      schema: {
        params: sessionParamsSchema,
        querystring: z.object({ afterSeq: z.coerce.number().int().nonnegative().optional() }),
      },
    },
    (req) => {
      services.store.getConversation(req.params.sessionId);
      return services.store.workspaceActivity(req.params.sessionId, req.query.afterSeq);
    },
  );
  app.get(
    "/v1/sessions/:sessionId/review",
    {
      schema: {
        params: sessionParamsSchema,
        querystring: z.object({ sha: shaSchema, file: fileSchema.optional() }).strict(),
      },
    },
    async (req) => {
      const { sha, file } = req.query;
      const snapshot = await review(services, req.params.sessionId, sha, file);
      if (!file) snapshot.notes = reviewNotes(services, req.params.sessionId, snapshot);
      return snapshot;
    },
  );
  app.post(
    "/v1/sessions/:sessionId/review/comments",
    { schema: { params: sessionParamsSchema, body: reviewCommentSchema } },
    async (req, reply) => {
      const { sha, file, line, side, endLine } = req.body;
      const snapshot = await review(services, req.params.sessionId, sha, file);
      if (!reviewRangeEnds(snapshot.lines, side, line).includes(endLine ?? line)) {
        throw new WorkflowConflictError(
          "Select a continuous range on one side of the checkpoint diff",
        );
      }
      const id = req.params.sessionId;
      const event = services.store.appendEvent(
        id,
        services.store.getOrchestratorRunId(id),
        "REVIEW_COMMENTED",
        req.body,
        { checkpointSha: sha, sourceClient: "WEB" },
      );
      return reply.code(201).send(event);
    },
  );
  app.get(
    "/v1/sessions/:sessionId/messages",
    {
      schema: {
        params: sessionParamsSchema,
        querystring: z
          .object({
            beforeSeq: z.coerce.number().int().positive().optional(),
            afterSeq: z.coerce.number().int().nonnegative().optional(),
          })
          .strict()
          .refine((q) => q.beforeSeq === undefined || q.afterSeq === undefined),
      },
    },
    (req) => {
      services.store.getConversation(req.params.sessionId);
      return services.store.sessionMessages(
        req.params.sessionId,
        req.query.beforeSeq,
        req.query.afterSeq,
      );
    },
  );
  app.post(
    "/v1/sessions/:sessionId/chat",
    { schema: { params: sessionParamsSchema, body: sessionMessageRequestSchema } },
    (req) => {
      if (
        req.body.chatOnly &&
        services.store.getConversation(req.params.sessionId).executionMode !== "CHAT_ONLY"
      )
        throw new WorkflowConflictError("此對話已加入專案，無法重送一般對話。");
      return gateway.sessionChat(
        req.params.sessionId,
        req.body.content,
        "WEB",
        req.body.messageId,
        req.body.attachments,
      );
    },
  );
}
