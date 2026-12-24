import websocket from "@fastify/websocket";
import type { NodeIncomingMessageLike } from "@modelcontextprotocol/node";
import type { ToolScope } from "@scrapyard/plugins";
import {
  activatedPromptSchema,
  activatedSkillSchema,
  activatePromptRequestSchema,
  activateSkillRequestSchema,
  actRequestSchema,
  agentRunSchema,
  answerNowRequestSchema,
  applyGoalOptionsRequestSchema,
  applyPatchInputSchema,
  applyPatchRequestSchema,
  approvalRequestSchema,
  astRewriteInputSchema,
  branchSessionRequestSchema,
  chatCompletionRequestSchema,
  checkpointSchema,
  contextChangeSchema,
  contextReportSchema,
  createSessionRequestSchema,
  enqueuePromptRequestSchema,
  eventQuerySchema,
  eventSchema,
  evolutionApplyRequestSchema,
  evolutionMetricSchema,
  evolutionProposalSchema,
  evolutionReplaySchema,
  forkSessionRequestSchema,
  generatePlanRequestSchema,
  githubApprovePushRequestSchema,
  githubPrCreateInputSchema,
  gitLandRequestSchema,
  goalOptionSetSchema,
  goalVerifyInputSchema,
  HARNESS_VERSION,
  ideCheckRequestSchema,
  ideCheckResultSchema,
  ideFleetSchema,
  ideQuerySchema,
  ideSyncRequestSchema,
  installedPluginSchema,
  interactiveApprovalSchema,
  lspCheckInputSchema,
  lspProviderCatalogSchema,
  lspRefactorInputSchema,
  lspRefactorResultSchema,
  moreThinkingRequestSchema,
  multiAgentResultSchema,
  mutationResultSchema,
  nodeExecRequestSchema,
  organizeSessionRequestSchema,
  planSpecSchema,
  pluginDiagnosticSchema,
  pluginInspectionSchema,
  promptCatalogEntrySchema,
  proposeGoalOptionsInputSchema,
  queuedPromptSchema,
  resolveInteractiveApprovalRequestSchema,
  restoreCheckpointRequestSchema,
  retryTasksRequestSchema,
  reviseGoalsRequestSchema,
  sessionBranchSchema,
  sessionControlStateSchema,
  sessionOrganizationSchema,
  sessionParamsSchema,
  sessionSchema,
  setGoalsRequestSchema,
  setThinkingLevelRequestSchema,
  skillCatalogEntrySchema,
  steeringMessageSchema,
  subGoalSchema,
  submitPlanRequestSchema,
  taskRouteSchema,
  taskSchema,
  termExecInputSchema,
  terminalResultSchema,
  termSessionInputSchema,
  toolResultSchema,
  ultracodeRequestSchema,
  webSteeringRequestSchema,
  workspaceSessionSchema,
  worktreeInspectionSchema,
  worktreeProbeSchema,
} from "@scrapyard/protocol";
import { acpPaths } from "@scrapyard/protocol/acp";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import Fastify from "fastify";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { registerAcp } from "../acp/transport.js";
import { type Settings, shouldUseLlamaContext } from "../config.js";
import { contextBudget } from "../context/budget.js";
import { chatInputTokens } from "../context/chat-memory.js";
import { memoryCards } from "../context/memory-map.js";
import { contextReport } from "../context/report.js";
import {
  CheckpointError,
  checkContextOverflow,
  HookError,
  ModelError,
  PolicyViolationError,
  RepositoryError,
  ScrapyardError,
  StoreError,
  WorkflowConflictError,
} from "../errors.js";
import { completionWasCut, OutputBudget, outputPolicy } from "../model/output-budget.js";
import { fetchCompletion } from "../model/retry-after.js";
import { thinkingFields } from "../model/thinking.js";
import type { AgentModel, PlanningModel } from "../model/types.js";
import { chargeResponse, RunUsage } from "../model/usage.js";
import { ContinuousRunner } from "../persistence/continuous-runner.js";
import { GatewayHealth, probeLocalModel } from "../persistence/gateway-health.js";
import { createServices, type Services } from "../services.js";
import { worktreeInspector } from "../terminal/inspect.js";
import { registerDraftRoutes } from "./draft.js";
import { registerIntegrationRoutes } from "./integrations.js";
import { createScrapyardMcpNodeHandler } from "./mcp-server.js";
import { renderMonitorHtml } from "./monitor.js";
import { registerObserverRoutes } from "./observer.js";
import { OpenAiCompatibilityGateway, openAiCompletion, openAiSse } from "./openai-gateway.js";
import { registerProjectRoutes } from "./projects.js";
import { JsonRpcHost } from "./rpc.js";
import { WebAccess } from "./web-access.js";
import { registerWorkspaceRoutes, steerReview } from "./workspace.js";
import { pendingApprovalCounts } from "./workspace-updates.js";

const errorSchema = z.object({ error: z.string(), kind: z.string() }).strict();
const modelsSchema = z
  .object({
    object: z.literal("list"),
    images: z.boolean(),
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
    gateway: GatewayHealth;
  }
}

export function createApp(
  settings: Settings,
  planningModel?: PlanningModel,
  agentModel?: AgentModel,
): FastifyInstance {
  const services = createServices(settings, planningModel, agentModel);
  const openAiGateway = new OpenAiCompatibilityGateway(
    services.store,
    services.engine,
    services.skills,
    services.multiAgent,
    services.controls,
    services.goals,
    async (sessionId, messages, signal, surface) => {
      const ledger = new RunUsage(
        services.store,
        sessionId,
        services.store.getOrchestratorRunId(sessionId),
        settings.maxTokensPerSession,
        surface,
      );
      const thinking = ledger.thinking;
      const llama = shouldUseLlamaContext(settings);
      const budget = new OutputBudget(outputPolicy(settings), ledger, 2048, thinking);
      const inputTokens = chatInputTokens(messages);
      const deadline = AbortSignal.any([
        AbortSignal.timeout(settings.modelTimeoutSeconds * 1000),
        ...(signal ? [signal] : []),
      ]);
      let decoded: unknown;
      for (let attempt = 1; ; attempt++) {
        const response = await fetchCompletion(
          settings.modelBaseUrl.replace(/\/$/, "") + "/chat/completions",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: "Bearer " + settings.modelApiKey,
            },
            redirect: "error",
            body: JSON.stringify({
              model: settings.modelName,
              stream: false,
              messages,
              ...thinkingFields(thinking, llama),
              ...budget.fields(inputTokens, "chat", attempt, llama),
            }),
            signal: deadline,
          },
          ledger,
        );
        if (!response.ok) {
          checkContextOverflow(response.status, await response.text());
          throw new Error(`Chat model returned HTTP ${response.status}`);
        }
        decoded = await response.json();
        const usage = chargeResponse(decoded, ledger);
        budget.observe(usage);
        if (!completionWasCut(decoded)) break;
        budget.truncated(usage, attempt, 3);
      }
      const data = z
        .object({
          choices: z
            .array(z.object({ message: z.object({ content: z.string().min(1) }) }))
            .nonempty(),
        })
        .parse(decoded);
      const [choice] = data.choices;
      if (!choice) throw new Error("Chat model returned no answer");
      return choice.message.content;
    },
    settings.modelImages === true,
    contextBudget(settings.contextBudget),
    settings.modelTimeoutSeconds * 1000,
  );
  const continuousRunner = settings.continuousEnabled
    ? new ContinuousRunner(services.store, services.multiAgent, {
        intervalMs: settings.continuousIntervalMs,
        onError: (error) => app.log.error(error),
        metaHarness: services.metaHarness,
        evolutionIntervalMs: settings.evolutionIntervalMs,
        maxConcurrentSessions: settings.maxConcurrentSessions,
        backend: services.backend,
        worktreeRetentionMs: settings.worktreeRetentionMs,
        terminalLogsDir: `${settings.dataDir}/terminal-logs`,
      })
    : null;
  const app = Fastify({
    logger: process.env.NODE_ENV !== "test" && {
      serializers: {
        req: (request: FastifyRequest) => ({
          method: request.method,
          url: request.url.split("?")[0] ?? "/",
          remoteAddress: request.ip,
        }),
      },
    },
  })
    .setValidatorCompiler(validatorCompiler)
    .setSerializerCompiler(serializerCompiler)
    .withTypeProvider<ZodTypeProvider>();
  app.decorate("services", services);
  const gateway = new GatewayHealth(
    services,
    continuousRunner,
    () => probeLocalModel(settings),
    (error) => app.log.error(error),
  );
  app.decorate("gateway", gateway);
  const probes = new Set(["/healthz", "/startupz", "/readyz"]);
  const webAccess = new WebAccess(services.store.database);
  const devicePath = "/v1/web/device";
  const bearerOf = (header: string | undefined) =>
    header?.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
  const unauthorized = { error: "unauthorized", kind: "auth_error" };
  // A browser grant may be revoked while waiting for a checkpoint or an IDE reply.
  const stillAuthorized = (token: string | undefined) =>
    !webAccess.isDeviceToken(token) || webAccess.deviceExpiry(token) !== undefined;
  const observerPaths = new Set([
    "/v1/observer/pair",
    "/v1/observer/redeem",
    "/v1/observer/tasks",
    "/v1/observer/device",
  ]);
  // The WebSocket plugin identifies upgrade sockets in onRequest. Authenticate
  // before parsing a body, after the plugin can clean up a declined handshake.
  app.addHook("preParsing", async (request, reply) => {
    const pathname = request.url.split("?", 1)[0] ?? "";
    const bearer = bearerOf(request.headers.authorization);
    if (request.routeOptions.url === "/v1/workspace/nodes") {
      reply.header("cache-control", "private, no-store");
      // A legacy monitor can supply a token via query. The fleet never accepts it here.
      if (request.url.includes("?"))
        return reply.code(400).send({ error: "Query not allowed", kind: "validation_error" });
    }
    if (Object.values(acpPaths).some((path) => path === request.routeOptions.url)) {
      if (request.headers.origin || request.url.includes("?"))
        return reply.code(403).send(unauthorized);
      return;
    }
    if (bearer?.startsWith("syda_")) return reply.code(401).send(unauthorized);
    // Observer methods check their own grant, including on token-free local listeners.
    if (observerPaths.has(request.routeOptions.url ?? "")) return;
    if (bearer?.startsWith("sydv_")) return reply.code(401).send(unauthorized);
    if (
      probes.has(pathname) ||
      pathname === "/health" ||
      pathname === "/monitor" ||
      pathname === "/" ||
      pathname === devicePath
    )
      return;
    if (request.method === "POST" && (pathname === "/v1/web/pair" || pathname === "/v1/web/redeem"))
      return;
    const expected = settings.apiToken;
    if (expected && bearer === expected) return;
    // The fork sends scoped device credentials even on a trusted token-free loopback listener.
    if (webAccess.isDeviceToken(bearer)) {
      if (!webAccess.accepts(bearer, request.method, pathname))
        return reply.code(401).send(unauthorized);
      return;
    }
    if (expected && (request.query as Record<string, unknown> | undefined)?.token !== expected)
      return reply.code(401).send(unauthorized);
  });
  registerObserverRoutes(app, services, webAccess, bearerOf);
  app.get(devicePath, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const expiresAt = webAccess.deviceExpiry(bearerOf(req.headers.authorization));
    return expiresAt ? { expiresAt } : reply.code(401).send(unauthorized);
  });
  app.post(devicePath, async (req, reply) => {
    reply.header("cache-control", "no-store");
    if (!settings.apiToken || bearerOf(req.headers.authorization) !== settings.apiToken)
      return reply.code(401).send(unauthorized);
    return webAccess.issueDevice();
  });
  app.delete(devicePath, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const device = bearerOf(req.headers.authorization);
    if (!device || !webAccess.isDeviceToken(device)) return reply.code(401).send(unauthorized);
    webAccess.forget(device);
    return reply.code(204).send();
  });
  app.post("/v1/web/pair", async (_req, reply) =>
    reply.header("cache-control", "no-store").send(webAccess.start()),
  );
  app.post(
    "/v1/web/redeem",
    { schema: { body: z.object({ proof: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict() } },
    async (req, reply) => {
      const result = webAccess.redeem(req.body.proof);
      return reply
        .header("cache-control", "no-store")
        .code(result.state === "approved" ? 200 : result.state === "pending" ? 202 : 410)
        .send(result);
    },
  );
  const rpc = new JsonRpcHost(services, openAiGateway, webAccess, settings.webUrl);
  for (const plugin of services.agentPlugins.list()) {
    for (const provider of plugin.harnessExtension?.lspProviders ?? []) {
      if (provider.kind !== "vscode-node") {
        continue;
      }
      services.lspProviders.register({
        ...provider,
        available: (query, scope, context) => rpc.canQuery(scope, { ...query, ...context }),
        invoke: (query, scope, context) =>
          rpc.call("lsp", query.operation, { ...query, ...context }, scope),
      });
    }
  }
  app.addHook("preClose", async () => {
    void gateway.drain();
  });
  app.addHook("onClose", async () => {
    await gateway.drain();
    rpc.close();
    await services.mcpHub.close();
    await services.lspProviders.close();
    await services.smartTerminal?.close();
    services.store.close();
  });
  app.addHook("onReady", async () => {
    gateway.start();
  });
  app.get("/healthz", async (_, reply) =>
    reply.header("cache-control", "no-store").send({ status: "alive" }),
  );
  app.get("/startupz", async (_, reply) =>
    reply
      .header("cache-control", "no-store")
      .code(gateway.startup ? 200 : 503)
      .send({ status: gateway.startup ? "started" : "unavailable" }),
  );
  app.get("/readyz", async (_, reply) => {
    const body = await gateway.readiness();
    return reply
      .header("cache-control", "no-store")
      .code(body.status === "ready" ? 200 : 503)
      .send(body);
  });
  registerErrorHandler(app);
  registerWorkspaceRoutes(app, services, openAiGateway, rpc);
  app.get(
    "/v1/workspace/nodes",
    { schema: { querystring: z.strictObject({}), response: { 200: ideFleetSchema } } },
    async () => rpc.ideFleet(),
  );
  registerDraftRoutes(app, services);
  registerProjectRoutes(app, services, settings, openAiGateway);
  registerIntegrationRoutes(app, services, settings.worktreeRoot);
  app.get("/", async (_request, reply) => reply.redirect(settings.webUrl ?? "/monitor"));
  app.get("/monitor", async (_request, reply) => {
    reply.header("content-type", "text/html; charset=utf-8");
    return reply.send(renderMonitorHtml());
  });
  const mcpNodeHandler = createScrapyardMcpNodeHandler(services);
  app.all("/mcp", async (request, reply) => {
    reply.hijack();
    if (!request.raw.method) {
      request.raw.method = request.method;
    }
    await mcpNodeHandler(request.raw as NodeIncomingMessageLike, reply.raw, request.body);
  });

  app.register(async (instance) => {
    await instance.register(websocket);
    registerAcp(instance, services, openAiGateway);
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

    app.post(
      "/v1/sessions/:sessionId/node/lsp_refactor",
      {
        schema: {
          params: sessionParamsSchema,
          body: lspRefactorInputSchema,
        },
      },
      async (request) => {
        services.policy.requireApplyPatch(services.engine.getSession(request.params.sessionId));
        return rpc.callNode(request.params.sessionId, "node.lsp_refactor", request.body);
      },
    );

    app.get(
      "/v1/sessions/:sessionId/nodes",
      {
        schema: {
          params: sessionParamsSchema,
        },
      },
      async (request) => {
        services.engine.getSession(request.params.sessionId);
        return rpc.listConnectedNodes(request.params.sessionId);
      },
    );

    // The browser may request only an aggregate, never an arbitrary IDE query or file.
    app.post(
      "/v1/sessions/:sessionId/node/check",
      {
        schema: {
          params: sessionParamsSchema,
          body: ideCheckRequestSchema,
          querystring: z.strictObject({}),
          response: { 200: ideCheckResultSchema, 401: errorSchema, 409: errorSchema },
        },
      },
      async (request, reply) => {
        const { sessionId } = request.params;
        services.engine.getSession(sessionId);
        reply.header("cache-control", "private, no-store");
        const token = bearerOf(request.headers.authorization);
        try {
          const result = await rpc.checkNode(sessionId, request.body);
          if (!stillAuthorized(token)) return reply.code(401).send(unauthorized);
          return ideCheckResultSchema.parse(result);
        } catch {
          if (!stillAuthorized(token)) return reply.code(401).send(unauthorized);
          return reply.code(409).send({
            kind: "ide_unavailable",
            error: "無法確認 IDE 診斷結果。請確認該節點仍在線、支援所選語言且沒有其他工作。",
          });
        }
      },
    );
    app.post(
      "/v1/sessions/:sessionId/node/sync",
      {
        schema: {
          params: sessionParamsSchema,
          body: ideSyncRequestSchema.nullish(),
          querystring: z.strictObject({}),
        },
      },
      async (request, reply) => {
        reply.header("cache-control", "private, no-store");
        const token = bearerOf(request.headers.authorization);
        try {
          const result = await rpc.syncSessionToNode(
            request.params.sessionId,
            request.body?.target,
            () => stillAuthorized(token),
          );
          if (!stillAuthorized(token)) return reply.code(401).send(unauthorized);
          // Do not forward file names or tool output on a browser device grant.
          return webAccess.isDeviceToken(token)
            ? { synced: result.synced, bytes: result.bytes, current: result.current === true }
            : result;
        } catch (error) {
          if (!stillAuthorized(token)) return reply.code(401).send(unauthorized);
          if (error instanceof PolicyViolationError) throw error;
          return reply.code(409).send({
            kind: "ide_sync_unconfirmed",
            error: "無法確認工作樹同步結果，請先在所選 IDE 檢查變更。",
          });
        }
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
            continuousRunner: z.boolean(),
          }),
        },
      },
    },
    async () => ({
      status: "ok" as const,
      harnessVersion: HARNESS_VERSION,
      database: settings.databasePath,
      continuousRunner: Boolean(continuousRunner),
    }),
  );

  app.get(
    "/v1/llama/slots/:slotId",
    {
      schema: {
        params: z.object({ slotId: z.coerce.number().int().nonnegative() }).strict(),
        response: {
          200: z
            .object({
              slotId: z.number().int(),
              nPast: z.number().int().nullable(),
              cacheTokens: z.number().int().nullable(),
              contextSize: z.number().int().nullable(),
              isProcessing: z.boolean(),
            })
            .strict(),
        },
      },
    },
    async (request) => services.llamaContext.inspectSlotHealth(request.params.slotId),
  );

  app.get("/v1/models", { schema: { response: { 200: modelsSchema } } }, async () => ({
    object: "list" as const,
    images: settings.modelImages === true,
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
      const headerChatId =
        typeof request.headers["chatui-conversation-id"] === "string" &&
        request.headers["chatui-conversation-id"]
          ? request.headers["chatui-conversation-id"]
          : typeof request.headers["x-openwebui-chat-id"] === "string"
            ? request.headers["x-openwebui-chat-id"]
            : typeof request.headers["x-chat-id"] === "string"
              ? request.headers["x-chat-id"]
              : undefined;
      const result = await openAiGateway.handle(request.body, headerChatId);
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
      if (request.body.reuseWorkflow)
        return services.engine.reuseWorkflow(request.body.reuseWorkflow);
      return services.engine.createSession(request.body.repoId, request.body.externalChatId);
    },
  );

  app.get(
    "/v1/sessions",
    {
      schema: {
        querystring: z.object({ approvals: z.literal("counts").optional() }),
        response: { 200: z.array(workspaceSessionSchema) },
      },
    },
    (request) => {
      const sessions = services.store.listConversations();
      if (!request.query.approvals) return sessions;
      const counts = pendingApprovalCounts(services);
      return sessions.map((s) => ({ ...s, pendingToolApprovals: counts.get(s.id) ?? 0 }));
    },
  );

  app.get(
    "/v1/sessions/:sessionId",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: sessionSchema },
      },
    },
    async (request) => services.store.getConversation(request.params.sessionId),
  );

  app.post(
    "/v1/sessions/:sessionId/branch",
    {
      schema: {
        params: sessionParamsSchema,
        querystring: z.strictObject({}),
        body: branchSessionRequestSchema,
        response: { 200: sessionBranchSchema },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "private, no-store");
      return services.store.branchSession(request.params.sessionId, request.body);
    },
  );

  app.post(
    "/v1/sessions/:sessionId/organize",
    {
      schema: {
        params: sessionParamsSchema,
        body: organizeSessionRequestSchema,
        response: { 200: sessionOrganizationSchema },
      },
    },
    async (request) =>
      services.store.organizeConversation(request.params.sessionId, request.body, "WEB"),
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
      services.engine.resolveApproval(
        request.params.sessionId,
        request.body.approved,
        request.body.planSeq,
      ),
  );

  app.post(
    "/v1/sessions/:sessionId/steer",
    {
      schema: {
        params: sessionParamsSchema,
        body: webSteeringRequestSchema,
        response: { 200: steeringMessageSchema },
      },
    },
    async (request) => {
      const { sessionId } = request.params;
      const body = request.body;
      return "reviewBatch" in body
        ? steerReview(services, sessionId, body.content, body.reviewBatch)
        : services.engine.steer(sessionId, body.content, body.sourceClient);
    },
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
    "/v1/sessions/:sessionId/task-route",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: taskRouteSchema },
      },
    },
    async (request) => services.engine.taskRoute(request.params.sessionId),
  );

  app.get(
    "/v1/plugins",
    { schema: { response: { 200: z.array(installedPluginSchema) } } },
    async () =>
      services.agentPlugins.list().map((plugin) => ({
        name: plugin.manifest.name,
        version: plugin.manifest.version ?? null,
        description: plugin.manifest.description ?? null,
        root: plugin.root,
        skills: plugin.skills.map((skill) => skill.name),
        mcpServers: plugin.mcpServers.map((server) => server.name),
        tools:
          plugin.harnessExtension?.tools.map((tool) => ({
            name: tool.name,
            group: tool.group,
            readOnly: tool.readOnly,
            implementation: tool.implementation,
          })) ?? [],
        diagnostics: plugin.diagnostics,
      })),
  );

  app.get(
    "/v1/plugins/capabilities",
    { schema: { response: { 200: pluginInspectionSchema } } },
    async () => services.inspectPlugins(),
  );

  app.get(
    "/v1/plugins/diagnostics",
    { schema: { response: { 200: z.array(pluginDiagnosticSchema) } } },
    async () => services.agentPlugins.diagnostics(),
  );

  app.get(
    "/v1/skills",
    {
      schema: {
        querystring: z.object({ sessionId: z.string().uuid().optional() }).strict(),
        response: { 200: z.array(skillCatalogEntrySchema) },
      },
    },
    async (request) => {
      const worktree = request.query.sessionId
        ? services.engine.getSession(request.query.sessionId).worktreePath
        : undefined;
      return services.skills.catalog(worktree).map((skill) => ({
        name: skill.name,
        description: skill.description,
        plugin: skill.source,
        location: skill.location,
      }));
    },
  );

  app.post(
    "/v1/skills/activate",
    {
      schema: {
        body: activateSkillRequestSchema,
        response: { 200: activatedSkillSchema },
      },
    },
    async (request) => {
      const worktree = request.body.sessionId
        ? services.engine.getSession(request.body.sessionId).worktreePath
        : undefined;
      const skill = services.skills.activate(request.body.name, worktree);
      return {
        name: skill.name,
        description: skill.description,
        plugin: skill.source,
        instructions: skill.instructions,
      };
    },
  );

  app.get(
    "/v1/prompts",
    { schema: { response: { 200: z.array(promptCatalogEntrySchema) } } },
    async () => services.prompts.list(),
  );

  app.get(
    "/v1/lsp-providers",
    { schema: { response: { 200: z.array(lspProviderCatalogSchema) } } },
    async () => services.lspProviders.catalog(),
  );

  const inspectWorktree = worktreeInspector(services, settings.worktreeRoot);
  app.post(
    "/v1/sessions/:sessionId/terminal/inspect",
    {
      schema: {
        params: sessionParamsSchema,
        body: worktreeProbeSchema,
        response: { 200: worktreeInspectionSchema },
      },
    },
    async (request) => inspectWorktree(request.params.sessionId, request.body),
  );
  app.post(
    "/v1/sessions/:sessionId/terminal/exec",
    {
      schema: {
        params: sessionParamsSchema,
        body: termExecInputSchema,
        response: { 200: terminalResultSchema },
      },
    },
    async (request) => {
      if (!services.smartTerminal) {
        throw new WorkflowConflictError("Smart Terminal plugin is not installed");
      }
      const agentRunId = services.store.getOrchestratorRunId(request.params.sessionId);
      return services.smartTerminal.exec(
        {
          sessionId: request.params.sessionId,
          agentRunId,
          role: "orchestrator",
          groups: ["shell"],
        },
        request.body,
      );
    },
  );

  app.post(
    "/v1/sessions/:sessionId/terminal/session",
    {
      schema: {
        params: sessionParamsSchema,
        body: termSessionInputSchema,
        response: { 200: terminalResultSchema },
      },
    },
    async (request) => {
      if (!services.smartTerminal) {
        throw new WorkflowConflictError("Smart Terminal plugin is not installed");
      }
      const agentRunId = services.store.getOrchestratorRunId(request.params.sessionId);
      return services.smartTerminal.session(
        {
          sessionId: request.params.sessionId,
          agentRunId,
          role: "orchestrator",
          groups: ["shell"],
        },
        request.body,
      );
    },
  );

  app.post(
    "/v1/sessions/:sessionId/code/apply-patch",
    {
      schema: {
        params: sessionParamsSchema,
        body: applyPatchInputSchema,
        response: { 200: mutationResultSchema },
      },
    },
    async (request) => {
      if (!services.codeMutation) {
        throw new WorkflowConflictError("code-mutate plugin is not installed");
      }
      return services.codeMutation.applyPatch(
        serviceScope(services, request.params.sessionId),
        request.body,
      );
    },
  );

  app.post(
    "/v1/sessions/:sessionId/code/ast-rewrite",
    {
      schema: {
        params: sessionParamsSchema,
        body: astRewriteInputSchema,
        response: { 200: mutationResultSchema },
      },
    },
    async (request) => {
      if (!services.codeMutation) {
        throw new WorkflowConflictError("code-mutate plugin is not installed");
      }
      return services.codeMutation.astRewrite(
        serviceScope(services, request.params.sessionId),
        request.body,
      );
    },
  );

  app.post(
    "/v1/sessions/:sessionId/lsp/check",
    {
      schema: {
        params: sessionParamsSchema,
        body: lspCheckInputSchema,
      },
    },
    async (request) => {
      if (!services.lspVerify) {
        throw new WorkflowConflictError("lsp-verify plugin is not installed");
      }
      return services.lspVerify.check(
        serviceScope(services, request.params.sessionId),
        request.body,
      );
    },
  );

  app.post(
    "/v1/sessions/:sessionId/lsp/refactor",
    {
      schema: {
        params: sessionParamsSchema,
        body: lspRefactorInputSchema,
        response: { 200: lspRefactorResultSchema },
      },
    },
    async (request) => {
      if (!services.lspVerify) {
        throw new WorkflowConflictError("lsp-verify plugin is not installed");
      }
      return services.lspVerify.refactor(
        serviceScope(services, request.params.sessionId),
        request.body,
      );
    },
  );

  app.post(
    "/v1/sessions/:sessionId/git/land",
    {
      schema: {
        params: sessionParamsSchema,
        body: gitLandRequestSchema,
      },
    },
    async (request) => {
      if (!services.gitWorkflow) {
        throw new WorkflowConflictError("git-workflow plugin is not installed");
      }
      return services.gitWorkflow.landSession(request.params.sessionId, request.body);
    },
  );

  app.delete(
    "/v1/sessions/:sessionId/worktree",
    {
      schema: {
        params: sessionParamsSchema,
      },
    },
    async (request) => {
      if (!services.gitWorkflow) {
        throw new WorkflowConflictError("git-workflow plugin is not installed");
      }
      return services.gitWorkflow.cleanupWorktree(request.params.sessionId);
    },
  );

  app.post(
    "/v1/sessions/:sessionId/github/approve-push",
    {
      schema: {
        params: sessionParamsSchema,
        body: githubApprovePushRequestSchema,
      },
    },
    async (request) => {
      if (!services.github) {
        throw new WorkflowConflictError("github plugin is not installed");
      }
      return services.github.approvePush(
        request.params.sessionId,
        request.body.approved,
        request.body.targetBranch,
      );
    },
  );

  app.post(
    "/v1/sessions/:sessionId/github/pr",
    {
      schema: {
        params: sessionParamsSchema,
        body: githubPrCreateInputSchema,
      },
    },
    async (request) => {
      if (!services.github) {
        throw new WorkflowConflictError("github plugin is not installed");
      }
      return services.github.createPullRequest(
        {
          sessionId: request.params.sessionId,
          agentRunId: services.store.getOrchestratorRunId(request.params.sessionId),
          role: "coder",
          groups: ["git"],
        },
        request.body,
      );
    },
  );

  app.post(
    "/v1/prompts/activate",
    {
      schema: {
        body: activatePromptRequestSchema,
        response: { 200: activatedPromptSchema },
      },
    },
    async (request) => services.prompts.activate(request.body.id),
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
        body: actRequestSchema.optional(),
        response: { 200: multiAgentResultSchema },
      },
    },
    async (request) =>
      services.multiAgent.executeReadyTasks(request.params.sessionId, request.body),
  );

  app.post(
    "/v1/sessions/:sessionId/cancel",
    {
      schema: {
        params: sessionParamsSchema,
      },
    },
    async (request) => services.multiAgent.cancel(request.params.sessionId),
  );

  app.post(
    "/v1/sessions/:sessionId/fork",
    {
      schema: {
        params: sessionParamsSchema,
        body: forkSessionRequestSchema.optional(),
        response: { 201: sessionSchema },
      },
    },
    async (request, reply) => {
      reply.code(201);
      return services.engine.forkSession(request.params.sessionId, request.body?.checkpointSha);
    },
  );

  app.get(
    "/v1/sessions/:sessionId/goals",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: z.array(subGoalSchema) },
      },
    },
    async (request) => {
      if (!services.goals) {
        throw new WorkflowConflictError("scrapyard-goal-mode plugin is not installed");
      }
      return services.goals.listGoals(request.params.sessionId);
    },
  );

  app.post(
    "/v1/sessions/:sessionId/goals",
    {
      schema: {
        params: sessionParamsSchema,
        body: setGoalsRequestSchema,
        response: { 201: z.array(subGoalSchema) },
      },
    },
    async (request, reply) => {
      if (!services.goals) {
        throw new WorkflowConflictError("scrapyard-goal-mode plugin is not installed");
      }
      reply.code(201);
      return services.goals.setGoals(request.params.sessionId, request.body, "user");
    },
  );

  app.post(
    "/v1/sessions/:sessionId/goals/revise",
    {
      schema: {
        params: sessionParamsSchema,
        body: reviseGoalsRequestSchema,
        response: { 200: z.array(subGoalSchema) },
      },
    },
    async (request) => {
      if (!services.goals) {
        throw new WorkflowConflictError("scrapyard-goal-mode plugin is not installed");
      }
      return services.goals.reviseGoals(request.params.sessionId, request.body);
    },
  );

  app.post(
    "/v1/sessions/:sessionId/goals/verify",
    {
      schema: {
        params: sessionParamsSchema,
        body: goalVerifyInputSchema.optional(),
      },
    },
    async (request) => {
      if (!services.goals) {
        throw new WorkflowConflictError("scrapyard-goal-mode plugin is not installed");
      }
      return services.goals.verifySubGoals(request.params.sessionId, request.body ?? {});
    },
  );

  const optionSetParamsSchema = z
    .object({
      sessionId: z.string().uuid(),
      optionSetId: z.string().uuid(),
    })
    .strict();

  app.get(
    "/v1/sessions/:sessionId/goals/options",
    {
      schema: {
        params: sessionParamsSchema,
        querystring: z.object({ onlyOpen: z.coerce.boolean().optional() }).strict(),
        response: { 200: z.array(goalOptionSetSchema) },
      },
    },
    async (request) => {
      if (!services.goals) {
        throw new WorkflowConflictError("scrapyard-goal-mode plugin is not installed");
      }
      return services.goals.listOptionSets(
        request.params.sessionId,
        request.query.onlyOpen === true,
      );
    },
  );

  app.post(
    "/v1/sessions/:sessionId/goals/options",
    {
      schema: {
        params: sessionParamsSchema,
        body: proposeGoalOptionsInputSchema,
      },
    },
    async (request, reply) => {
      if (!services.goals) {
        throw new WorkflowConflictError("scrapyard-goal-mode plugin is not installed");
      }
      const runId = services.store.getOrchestratorRunId(request.params.sessionId);
      const resolution = await services.goals.proposeOptionSet(
        request.params.sessionId,
        runId,
        "planner",
        request.body,
      );
      return reply.code(201).send(resolution);
    },
  );

  app.post(
    "/v1/sessions/:sessionId/goals/options/:optionSetId/apply",
    {
      schema: {
        params: optionSetParamsSchema,
        body: applyGoalOptionsRequestSchema,
      },
    },
    async (request) => {
      if (!services.goals) {
        throw new WorkflowConflictError("scrapyard-goal-mode plugin is not installed");
      }
      return services.goals.applyOptionSet(
        request.params.sessionId,
        request.params.optionSetId,
        request.body,
      );
    },
  );

  app.post(
    "/v1/sessions/:sessionId/goals/options/:optionSetId/dismiss",
    {
      schema: {
        params: optionSetParamsSchema,
        body: z
          .object({ reason: z.string().trim().max(1_000).optional() })
          .strict()
          .optional(),
      },
    },
    async (request) => {
      if (!services.goals) {
        throw new WorkflowConflictError("scrapyard-goal-mode plugin is not installed");
      }
      return services.goals.dismissOptionSet(
        request.params.sessionId,
        request.params.optionSetId,
        request.body?.reason,
      );
    },
  );

  app.get(
    "/v1/sessions/:sessionId/approvals",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: z.array(interactiveApprovalSchema) },
      },
    },
    async (request) => {
      services.engine.getSession(request.params.sessionId);
      return services.approvals.list(request.params.sessionId);
    },
  );

  const approvalItemParamsSchema = z
    .object({
      sessionId: z.string().uuid(),
      approvalId: z.string().uuid(),
    })
    .strict();

  app.post(
    "/v1/sessions/:sessionId/approvals/:approvalId",
    {
      schema: {
        params: approvalItemParamsSchema,
        body: resolveInteractiveApprovalRequestSchema,
        response: { 200: interactiveApprovalSchema },
      },
    },
    async (request) =>
      services.approvals.resolveApproval(
        request.params.sessionId,
        request.params.approvalId,
        request.body.approved,
        request.body.note,
      ),
  );

  app.get(
    "/v1/sessions/:sessionId/controls",
    {
      schema: {
        params: sessionParamsSchema,
        response: { 200: sessionControlStateSchema },
      },
    },
    async (request) => services.controls.getState(request.params.sessionId),
  );

  app.post(
    "/v1/sessions/:sessionId/stop",
    {
      schema: {
        params: sessionParamsSchema,
      },
    },
    async (request) => services.multiAgent.cancel(request.params.sessionId),
  );

  app.post(
    "/v1/sessions/:sessionId/pause",
    {
      schema: {
        params: sessionParamsSchema,
        body: z
          .object({ reason: z.string().trim().max(1_000).optional() })
          .strict()
          .optional(),
        response: { 200: sessionControlStateSchema },
      },
    },
    async (request) => services.controls.pause(request.params.sessionId, request.body?.reason),
  );

  app.post(
    "/v1/sessions/:sessionId/continue",
    {
      schema: {
        params: sessionParamsSchema,
        body: actRequestSchema.optional(),
      },
    },
    async (request) =>
      services.multiAgent.continueExecution(request.params.sessionId, request.body),
  );

  app.post(
    "/v1/sessions/:sessionId/retry",
    {
      schema: {
        params: sessionParamsSchema,
        body: retryTasksRequestSchema.optional(),
      },
    },
    async (request) =>
      services.multiAgent.retryTasks(request.params.sessionId, {
        ...(request.body?.taskId ? { taskId: request.body.taskId } : {}),
        bumpThinking: request.body?.bumpThinking ?? false,
        execute: request.body?.execute ?? true,
      }),
  );

  app.post(
    "/v1/sessions/:sessionId/answer-now",
    {
      schema: {
        params: sessionParamsSchema,
        body: answerNowRequestSchema.optional(),
        response: { 200: sessionControlStateSchema },
      },
    },
    async (request) =>
      services.controls.requestAnswerNow(request.params.sessionId, request.body?.note),
  );

  app.post(
    "/v1/sessions/:sessionId/thinking",
    {
      schema: {
        params: sessionParamsSchema,
        body: setThinkingLevelRequestSchema,
        response: { 200: sessionControlStateSchema },
      },
    },
    async (request) =>
      services.controls.setThinkingLevel(request.params.sessionId, request.body.level),
  );

  app.post(
    "/v1/sessions/:sessionId/thinking/more",
    {
      schema: {
        params: sessionParamsSchema,
        body: moreThinkingRequestSchema.optional(),
        response: { 200: sessionControlStateSchema },
      },
    },
    async (request) => services.controls.moreThinking(request.params.sessionId, request.body?.note),
  );

  app.post(
    "/v1/sessions/:sessionId/ultracode",
    {
      schema: {
        params: sessionParamsSchema,
        body: ultracodeRequestSchema.optional(),
      },
    },
    async (request) => {
      const enabled = request.body?.enabled ?? true;
      const controls = services.controls.setUltracode(request.params.sessionId, enabled);
      if (enabled && request.body?.objective) {
        const plan = await services.engine.generatePlan(
          request.params.sessionId,
          request.body.objective,
        );
        return { controls, plan };
      }
      return { controls, plan: null };
    },
  );

  app.get(
    "/v1/sessions/:sessionId/queue",
    {
      schema: {
        params: sessionParamsSchema,
        querystring: z.object({ onlyQueued: z.coerce.boolean().optional() }).strict(),
        response: { 200: z.array(queuedPromptSchema) },
      },
    },
    async (request) =>
      services.controls.listQueue(request.params.sessionId, request.query.onlyQueued !== false),
  );

  app.post(
    "/v1/sessions/:sessionId/queue",
    {
      schema: {
        params: sessionParamsSchema,
        body: enqueuePromptRequestSchema,
        response: { 201: queuedPromptSchema },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          services.controls.enqueue(
            request.params.sessionId,
            request.body.content,
            request.body.sourceClient,
          ),
        ),
  );

  app.delete(
    "/v1/sessions/:sessionId/queue",
    {
      schema: {
        params: sessionParamsSchema,
      },
    },
    async (request) => services.controls.clearQueue(request.params.sessionId),
  );

  app.post(
    "/v1/sessions/:sessionId/context-policy",
    {
      schema: {
        params: sessionParamsSchema,
        body: contextChangeSchema,
        querystring: z.strictObject({}),
        response: { 200: contextReportSchema },
      },
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      if (
        request.body.action === "set" &&
        request.body.review &&
        (!settings.contextReview ||
          services.store.getConversation(request.params.sessionId).executionMode === "CHAT_ONLY")
      )
        throw new WorkflowConflictError("此對話未開放背景覆核。");
      if (request.body.action === "set" && request.body.pins?.length) {
        const allowed = new Set(
          memoryCards(services.store, request.params.sessionId, undefined, request.body.pins).map(
            (c) => c.answer,
          ),
        );
        if (request.body.pins.some((seq) => !allowed.has(seq)))
          throw new WorkflowConflictError("無法釘選此來源。");
      }
      services.store.changeContext(request.params.sessionId, request.body);
      return contextReport(services.store, request.params.sessionId, settings.contextReview);
    },
  );

  app.get(
    "/v1/sessions/:sessionId/context",
    {
      schema: {
        params: sessionParamsSchema,
        querystring: z.strictObject({}),
        response: { 200: contextReportSchema },
      },
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      return contextReport(services.store, request.params.sessionId, settings.contextReview);
    },
  );

  app.post(
    "/v1/sessions/:sessionId/compact",
    {
      schema: {
        params: sessionParamsSchema,
      },
    },
    async (request) => {
      const { sessionId } = request.params;
      if (services.store.getConversation(sessionId).executionMode === "CHAT_ONLY") {
        const { content } = await openAiGateway.sessionChat(sessionId, "/compact", "WEB");
        return { sessionId, rendered: content, changedFiles: [], queued: false };
      }
      return services.multiAgent.compactNow(sessionId);
    },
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

function serviceScope(services: Services, sessionId: string): ToolScope {
  return {
    sessionId,
    agentRunId: services.store.getOrchestratorRunId(sessionId),
    role: "coder",
    groups: ["filesystem", "lsp"],
  };
}
