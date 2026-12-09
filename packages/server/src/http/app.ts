import websocket from "@fastify/websocket";
import {
  agentRunSchema,
  applyPatchRequestSchema,
  approvalRequestSchema,
  chatCompletionRequestSchema,
  checkpointSchema,
  createSessionRequestSchema,
  eventQuerySchema,
  eventSchema,
  evolutionApplyRequestSchema,
  evolutionMetricSchema,
  evolutionProposalSchema,
  evolutionReplaySchema,
  generatePlanRequestSchema,
  HARNESS_VERSION,
  ideQuerySchema,
  multiAgentResultSchema,
  nodeExecRequestSchema,
  planSpecSchema,
  restoreCheckpointRequestSchema,
  sessionParamsSchema,
  sessionSchema,
  steeringMessageSchema,
  steeringRequestSchema,
  submitPlanRequestSchema,
  taskSchema,
  toolResultSchema,
} from "@scrapyard/protocol";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import Fastify from "fastify";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { z } from "zod";
import type { Settings } from "../config.js";
import {
  CheckpointError,
  HookError,
  ModelError,
  PolicyViolationError,
  RepositoryError,
  ScrapyardError,
  StoreError,
  WorkflowConflictError,
} from "../errors.js";
import type { PlanningModel } from "../model/types.js";
import { ContinuousRunner } from "../persistence/continuous-runner.js";
import { createServices, type Services } from "../services.js";
import { OpenAiCompatibilityGateway, openAiCompletion, openAiSse } from "./openai-gateway.js";
import { JsonRpcHost } from "./rpc.js";

const errorSchema = z.object({ error: z.string(), kind: z.string() }).strict();
const modelsSchema = z
  .object({
    object: z.literal("list"),
    data: z.array(
      z
        .object({
          id: z.string(),
          object: z.literal("model"),
          created: z.literal(0),
          owned_by: z.literal("scrapyard"),
        })
        .strict(),
    ),
  })
  .strict();
const resumeSchema = z
  .object({
    state: z.enum(["resumed", "idle"]),
    toolResult: toolResultSchema.nullable(),
  })
  .strict();

declare module "fastify" {
  interface FastifyInstance {
    services: Services;
  }
}

export function createApp(settings: Settings, planningModel?: PlanningModel): FastifyInstance {
  const services = createServices(settings, planningModel);
  const openAiGateway = new OpenAiCompatibilityGateway(services.store, services.engine);
  const continuousRunner = settings.continuousEnabled
    ? new ContinuousRunner(services.store, services.multiAgent, {
        intervalMs: settings.continuousIntervalMs,
        onError: (error) => app.log.error(error),
        metaHarness: services.metaHarness,
        evolutionIntervalMs: settings.evolutionIntervalMs,
      })
    : null;
  const app = Fastify({
    logger: process.env.NODE_ENV !== "test",
  })
    .setValidatorCompiler(validatorCompiler)
    .setSerializerCompiler(serializerCompiler)
    .withTypeProvider<ZodTypeProvider>();
  app.decorate("services", services);
  const rpc = new JsonRpcHost(services);
  services.capabilityRouter.setProvider("lsp", rpc);
  app.addHook("onClose", async () => {
    await continuousRunner?.stop();
    rpc.close();
    services.store.close();
  });
  app.addHook("onReady", async () => {
    continuousRunner?.start();
  });
  registerErrorHandler(app);

  app.register(async (instance) => {
    await instance.register(websocket);
    instance.get("/v1/ws", { websocket: true }, (socket) => {
      rpc.attach(socket);
    });

    app.post(
      "/v1/sessions/:sessionId/node/ide_query",
      {
        schema: {
          params: sessionParamsSchema,
          body: ideQuerySchema,
        },
      },
      async (request) => rpc.callNode(request.params.sessionId, "node.ide_query", request.body),
    );

    app.post(
      "/v1/sessions/:sessionId/node/apply_patch",
      {
        schema: {
          params: sessionParamsSchema,
          body: applyPatchRequestSchema,
        },
      },
      async (request) => {
        const session = services.engine.getSession(request.params.sessionId);
        services.policy.requireApplyPatch(session);
        services.policy.validatePatch(request.body.patch);
        return rpc.callNode(request.params.sessionId, "node.apply_patch", {
          patch: request.body.patch,
        });
      },
    );

    app.post(
      "/v1/sessions/:sessionId/node/exec_sandbox",
      {
        schema: {
          params: sessionParamsSchema,
          body: nodeExecRequestSchema,
        },
      },
      async (request) => {
        const session = services.engine.getSession(request.params.sessionId);
        services.policy.requireApplyPatch(session);
        return rpc.callNode(request.params.sessionId, "node.exec_sandbox", request.body);
      },
    );
  });

  app.get(
    "/health",
    {
      schema: {
        response: {
          200: z.object({
            status: z.literal("ok"),
            harnessVersion: z.string(),
            database: z.string(),
          }),
        },
      },
    },
    async () => ({
      status: "ok" as const,
      harnessVersion: HARNESS_VERSION,
      database: settings.databasePath,
    }),
  );

  app.get("/v1/models", { schema: { response: { 200: modelsSchema } } }, async () => ({
    object: "list" as const,
    data: (await services.registry.list()).map((repoId) => ({
      id: `scrapyard/${repoId} (remote)`,
      object: "model" as const,
      created: 0 as const,
      owned_by: "scrapyard" as const,
    })),
  }));

  app.post(
    "/v1/chat/completions",
    {
      schema: {
        body: chatCompletionRequestSchema,
      },
    },
    async (request, reply) => {
      const result = await openAiGateway.handle(request.body);
      if (request.body.stream) {
        reply.header("content-type", "text/event-stream");
        reply.header("cache-control", "no-cache");
        reply.header("connection", "keep-alive");
        return reply.send(openAiSse(result));
      }
      return openAiCompletion(result);
    },
  );

  app.post(
    "/v1/sessions",
    {
      schema: {
        body: createSessionRequestSchema,
        response: { 201: sessionSchema },
      },
    },
    async (request, reply) => {
      reply.code(201);
      return services.engine.createSession(request.body.repoId, request.body.externalChatId);
    },
  );

  app.get("/v1/sessions", { schema: { response: { 200: z.array(sessionSchema) } } }, async () =>
    services.engine.listSessions(),
  );

  app.get(
    "/v1/sessions/:sessionId",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: sessionSchema },
      },
    },
    async (request) => services.engine.getSession(request.params.sessionId),
  );

  app.post(
    "/v1/sessions/:sessionId/plan",
    {
      schema: {
        params: sessionParamsSchema,
        body: generatePlanRequestSchema,
        response: { 200: planSpecSchema },
      },
    },
    async (request) =>
      services.engine.generatePlan(request.params.sessionId, request.body.objective),
  );

  app.post(
    "/v1/sessions/:sessionId/plan/manual",
    {
      schema: {
        params: sessionParamsSchema,
        body: submitPlanRequestSchema,
        response: { 200: planSpecSchema },
      },
    },
    async (request) => services.engine.submitPlan(request.params.sessionId, request.body.plan),
  );

  app.post(
    "/v1/sessions/:sessionId/approval",
    {
      schema: {
        params: sessionParamsSchema,
        body: approvalRequestSchema,
        response: { 200: sessionSchema },
      },
    },
    async (request) =>
      services.engine.resolveApproval(request.params.sessionId, request.body.approved),
  );

  app.post(
    "/v1/sessions/:sessionId/steer",
    {
      schema: {
        params: sessionParamsSchema,
        body: steeringRequestSchema,
        response: { 200: steeringMessageSchema },
      },
    },
    async (request) =>
      services.engine.steer(
        request.params.sessionId,
        request.body.content,
        request.body.sourceClient,
      ),
  );

  app.get(
    "/v1/sessions/:sessionId/steering",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: z.array(steeringMessageSchema) },
      },
    },
    async (request) => services.store.listSteering(request.params.sessionId),
  );

  app.post(
    "/v1/sessions/:sessionId/tools/apply_patch",
    {
      schema: {
        params: sessionParamsSchema,
        body: applyPatchRequestSchema,
        response: { 200: toolResultSchema },
      },
    },
    async (request) => services.engine.applyPatch(request.params.sessionId, request.body.patch),
  );

  app.post(
    "/v1/sessions/:sessionId/checkpoints/restore",
    {
      schema: {
        params: sessionParamsSchema,
        body: restoreCheckpointRequestSchema,
        response: { 200: sessionSchema },
      },
    },
    async (request) =>
      services.engine.restoreCheckpoint(request.params.sessionId, request.body.checkpointSha),
  );

  app.get(
    "/v1/sessions/:sessionId/checkpoints",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: z.array(checkpointSchema) },
      },
    },
    async (request) => services.store.listCheckpoints(request.params.sessionId),
  );

  app.get(
    "/v1/sessions/:sessionId/events",
    {
      schema: {
        params: sessionParamsSchema,
        querystring: eventQuerySchema,
        response: { 200: z.array(eventSchema) },
      },
    },
    async (request) =>
      services.engine.listEvents(
        request.params.sessionId,
        request.query.afterSeq,
        request.query.limit,
      ),
  );

  app.get(
    "/v1/sessions/:sessionId/tasks",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: z.array(taskSchema) },
      },
    },
    async (request) => services.store.listTasks(request.params.sessionId),
  );

  app.get(
    "/v1/sessions/:sessionId/agent-runs",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: z.array(agentRunSchema) },
      },
    },
    async (request) => services.store.listAgentRuns(request.params.sessionId),
  );

  app.post(
    "/v1/sessions/:sessionId/resume",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: resumeSchema },
      },
    },
    async (request) => {
      const toolResult = await services.engine.resume(request.params.sessionId);
      return {
        state: toolResult ? ("resumed" as const) : ("idle" as const),
        toolResult,
      };
    },
  );

  app.post(
    "/v1/sessions/:sessionId/complete",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: sessionSchema },
      },
    },
    async (request) => services.engine.completeSession(request.params.sessionId),
  );

  app.post(
    "/v1/sessions/:sessionId/act",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: multiAgentResultSchema },
      },
    },
    async (request) => services.multiAgent.executeReadyTasks(request.params.sessionId),
  );

  app.get("/v1/meta/metrics", { schema: { response: { 200: evolutionMetricSchema } } }, async () =>
    services.metaHarness.metrics(),
  );

  app.get(
    "/v1/evolution/proposals",
    { schema: { response: { 200: z.array(evolutionProposalSchema) } } },
    async () => services.store.listEvolutionProposals(),
  );

  app.post(
    "/v1/sessions/:sessionId/evolution/propose",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: evolutionProposalSchema.nullable() },
      },
    },
    async (request) => services.metaHarness.propose(request.params.sessionId),
  );

  const proposalParamsSchema = z.object({ proposalId: z.string().uuid() }).strict();
  app.post(
    "/v1/evolution/proposals/:proposalId/replay",
    {
      schema: {
        params: proposalParamsSchema,
        response: { 200: evolutionReplaySchema },
      },
    },
    async (request) => services.metaHarness.shadowReplay(request.params.proposalId),
  );

  app.post(
    "/v1/evolution/proposals/:proposalId/apply",
    {
      schema: {
        params: proposalParamsSchema,
        body: evolutionApplyRequestSchema,
        response: { 200: evolutionProposalSchema },
      },
    },
    async (request) => services.metaHarness.apply(request.params.proposalId),
  );

  return app;
}

function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
    if (error.validation) {
      return reply
        .code(400)
        .send(errorSchema.parse({ error: error.message, kind: "validation_error" }));
    }
    if (error instanceof PolicyViolationError) {
      return sendError(reply, 403, "policy_violation", error);
    }
    if (error instanceof RepositoryError) {
      return sendError(reply, 400, "repository_error", error);
    }
    if (error instanceof CheckpointError) {
      return sendError(reply, 409, "checkpoint_error", error);
    }
    if (error instanceof HookError) {
      return sendError(reply, 422, "hook_error", error);
    }
    if (error instanceof ModelError) {
      return sendError(reply, 502, "model_error", error);
    }
    if (error instanceof WorkflowConflictError) {
      return sendError(reply, 409, "workflow_conflict", error);
    }
    if (error instanceof StoreError) {
      const notFound = /was not found|does not belong/.test(error.message);
      return sendError(reply, notFound ? 404 : 409, "store_error", error);
    }
    if (error instanceof ScrapyardError) {
      return sendError(reply, 500, "scrapyard_error", error);
    }
    app.log.error(error);
    return sendError(reply, 500, "internal_error", new Error("internal server error"));
  });
}

function sendError(
  reply: FastifyReply,
  statusCode: number,
  kind: string,
  error: Error,
): FastifyReply {
  return reply.code(statusCode).send(errorSchema.parse({ error: error.message, kind }));
}
