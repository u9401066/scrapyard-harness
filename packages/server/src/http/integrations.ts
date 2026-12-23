// SPDX-License-Identifier: Apache-2.0

import {
  type AssemblyQuery,
  assemblyHistorySchema,
  assemblyQuerySchema,
  integrationActionSchema,
  integrationQuerySchema,
  recipeBookSchema,
  recipeRequestSchema,
  type WorkspaceIntegrations,
  workflowBoardSchema,
  workflowRequestSchema,
  workspaceIntegrationsSchema,
} from "@scrapyard/protocol";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { activationSignals } from "../agents/activation.js";
import { minimalTool } from "../agents/tool-router.js";
import { WorkflowConflictError } from "../errors.js";
import { assemblyHistory, inspectAssembly } from "../plugins/assembly.js";
import type { Services } from "../services.js";
import {
  label,
  modelLabel,
  projectRoot,
  publicDescription,
  publicId,
  secretLike,
  visibleServer,
} from "./integration-guard.js";
import { recipes } from "./recipes.js";
import { workflow } from "./workflow.js";

export function roundHistory(services: Services, query: AssemblyQuery) {
  const registered = new Set(
    services
      .inspectPlugins()
      .tools.filter((tool) => tool.registered && publicId(tool.name))
      .map((tool) => tool.name),
  );
  return assemblyHistory(services.store, registered, query);
}

const route = "/v1/workspace/integrations";
export function registerIntegrationRoutes(
  instance: FastifyInstance,
  services: Services,
  worktreeRoot: string,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const { store, integrations, mcpHub, skills } = services;
  app.post(
    "/v1/workspace/workflow",
    { schema: { body: workflowRequestSchema, response: { 200: workflowBoardSchema } } },
    async (req, reply) => {
      reply.header("cache-control", "private, no-store");
      return workflow(services, req.body, "WEB");
    },
  );
  app.post(
    "/v1/workspace/assembly",
    { schema: { body: assemblyQuerySchema, response: { 200: assemblyHistorySchema } } },
    async (req, reply) => {
      reply.header("cache-control", "private, no-store");
      return roundHistory(services, req.body);
    },
  );
  app.post(
    "/v1/workspace/recipes",
    { schema: { body: recipeRequestSchema, response: { 200: recipeBookSchema } } },
    async (req, reply) => {
      reply.header("cache-control", "private, no-store");
      return recipes(services, req.body, "WEB");
    },
  );
  const context = async (sessionId?: string) => {
    const session = sessionId ? store.getConversation(sessionId) : undefined;
    const dir = projectRoot(session, worktreeRoot);
    const definitions = dir ? await services.agentDefinitions.loadProjectDefinitions(dir) : [];
    // Reading untrusted files yields. Recheck the scope before allowing a write.
    const current = sessionId && dir ? store.getConversation(sessionId) : session;
    if (dir && projectRoot(current, worktreeRoot) !== dir)
      throw new WorkflowConflictError("對話工作樹已變更，請重新整理。");
    return { dir, definitions, canActivate: !!dir && current?.status !== "COMPLETED" };
  };
  async function project(
    sessionId?: string,
    objective?: string,
    snapshot?: Awaited<ReturnType<typeof context>>,
  ): Promise<WorkspaceIntegrations> {
    const { dir, definitions, canActivate } = snapshot ?? (await context(sessionId));
    const report = services.inspectPlugins(objective, definitions);
    const disabled = integrations.state(sessionId);
    const minimal = sessionId && store.contextPolicy(sessionId).minimal;
    const excluded = (t: string) => disabled.tools.has(t) || (minimal && !minimalTool(t));
    const allowed = (tools: string[]) => tools.filter((t) => !excluded(t) && publicId(t));
    const signals = activationSignals({ objective: objective ?? "", taskTitle: objective ?? "" });
    const routes = services.multiAgent.modelRoutes(definitions);
    const previews = report.agents.map((a) => {
      const agent = label(a.name);
      const route = routes.find((r) => r.agent === a.name);
      const limit = route ? services.multiAgent.toolLimit(route.route) : undefined;
      const candidates = integrations.candidates(
        sessionId,
        a.role,
        signals,
        a.selected.filter(publicId),
        a.eligible.filter(publicId),
        !!minimal,
      );
      const eligible = allowed(candidates);
      const { denied } = integrations.evaluate(
        sessionId,
        a.role,
        signals,
        candidates,
        eligible,
        !!minimal,
      );
      const offered = eligible.filter((t) => !denied.has(t)).slice(0, limit);
      const { trace } = integrations.evaluate(
        sessionId,
        a.role,
        signals,
        candidates,
        offered,
        !!minimal,
      );
      return { agent, trace };
    });
    let hooks: WorkspaceIntegrations["hooks"] = [];
    let hookStatus: WorkspaceIntegrations["hookStatus"] = "no-project";
    if (dir) {
      try {
        const matchers = new Set(["*", "on_stop", ...report.tools.map((tool) => tool.name)]);
        hooks = (await services.hookRunner.inspect(dir)).map((h) => ({
          ...h,
          matcher:
            h.matcher === "*" ? "*" : matchers.has(h.matcher) ? label(h.matcher) : "(hidden)",
        }));
        hookStatus = "ready";
      } catch {
        hookStatus = "invalid";
      }
    }
    const allSkills = skills.catalog(dir);
    const pending = sessionId ? services.engine.pendingSkills(sessionId) : new Set<string>();
    const catalog = allSkills.filter(
      (s) =>
        publicId(s.name) &&
        publicId(s.source) &&
        !(s.source === "project" && s.location.startsWith("agent-plugin://")),
    );
    return {
      assembly: {
        previews,
        ...inspectAssembly(
          services.agentPlugins,
          store,
          new Set(report.plugins.map((p) => p.name).filter(publicId)),
          new Set(
            report.tools
              .filter((t) => t.registered)
              .map((t) => t.name)
              .filter(publicId),
          ),
          sessionId,
        ),
      },
      sessionId: sessionId ?? null,
      canActivate,
      plugins: report.plugins.map((p) => ({
        ...p,
        name: label(p.name),
        version:
          p.version &&
          !secretLike.test(p.version) &&
          /^\d+\.\d+\.\d+(?:[-+][a-z0-9.-]+)?$/i.test(p.version)
            ? p.version
            : null,
      })),
      tools: report.tools.map((t) => ({ ...t, name: label(t.name), owners: t.owners.map(label) })),
      agents: report.agents.map((a, index) => ({
        ...a,
        name: label(a.name),
        ...(a.provider ? { provider: label(a.provider) } : {}),
        eligible: allowed(a.eligible),
        selected: previews[index]!.trace.visible,
        blocked: [
          ...a.blocked.map((b) => ({ ...b, name: label(b.name) })),
          ...a.eligible
            .filter((t) => excluded(t) && publicId(t))
            .map((name) => ({ name, reason: "session" as const })),
        ],
      })),
      issues: report.issues.map((issue) => ({
        ...issue,
        owner: issue.owner === null ? null : label(issue.owner),
        target: visibleServer(issue.target) ? issue.target : "(hidden)",
      })),
      modelRoutes: routes.map(({ agent, route, model, fallback }) => ({
        agent: label(agent),
        route: label(route),
        model: modelLabel(model),
        fallback,
      })),
      pluginControls: integrations.controls(disabled.plugin),
      skills: catalog.map(({ name, source, description }) => ({
        name,
        source,
        description: publicDescription(description),
        pending: pending.has(source + "/" + name),
      })),
      mcp: mcpHub
        .overview(disabled.mcp)
        .filter((s) => visibleServer(s.id))
        .map((server) => ({ ...server, tools: server.tools.filter(publicId) })),
      hooks,
      hookStatus,
    };
  }
  app.get(
    route,
    {
      schema: {
        querystring: integrationQuerySchema,
        response: { 200: workspaceIntegrationsSchema },
      },
    },
    async (req, reply) => {
      reply.header("cache-control", "private, no-store");
      return project(req.query.sessionId);
    },
  );
  app.post(
    route,
    { schema: { body: integrationActionSchema, response: { 200: workspaceIntegrationsSchema } } },
    async (req, reply) => {
      reply.header("cache-control", "private, no-store");
      const input = req.body;
      if (input.action === "preview") return project(input.sessionId, input.objective);
      const snapshot = await context(input.sessionId);
      const { dir, canActivate } = snapshot;
      if ("id" in input && !visibleServer(input.id))
        throw new WorkflowConflictError("這個 MCP 伺服器不在可管理的清單。");
      if (input.action === "check-mcp") {
        const server = mcpHub
          .overview(integrations.state(input.sessionId).mcp)
          .find((s) => s.id === input.id);
        if (!server?.enabled || server.status === "unsupported")
          throw new WorkflowConflictError("這個 MCP 伺服器不在可檢查的清單。");
        await mcpHub.catalog((id) => id === input.id);
        return project(input.sessionId, undefined, snapshot);
      }
      if (!canActivate || !dir)
        throw new WorkflowConflictError("請選擇尚未完成且已加入專案的對話。");
      if (input.action === "activate-skill") {
        const entry = skills.catalog(dir).find((s) => s.name === input.name);
        if (
          !entry ||
          !publicId(entry.name) ||
          !publicId(entry.source) ||
          entry.source !== input.source ||
          (entry.source === "project" && entry.location.startsWith("agent-plugin://"))
        )
          throw new WorkflowConflictError("技能或來源已變更，請重新整理。");
        let selected: ReturnType<typeof skills.activate>;
        try {
          selected = skills.activate(input.name, dir);
        } catch {
          throw new WorkflowConflictError("無法載入此技能。");
        }
        if (selected.source !== input.source) throw new WorkflowConflictError("技能來源已變更。");
        await services.engine.steerSkill(input.sessionId, selected, "WEB");
      } else if (input.action === "set-plugin")
        integrations.set(input.sessionId, "plugin", input.name, input.enabled);
      else integrations.set(input.sessionId, "mcp", input.id, input.enabled);
      return project(input.sessionId, undefined, snapshot);
    },
  );
}
