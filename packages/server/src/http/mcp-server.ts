import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { HARNESS_VERSION } from "@scrapyard/protocol";
import { z } from "zod";
import type { Services } from "../services.js";

export function createScrapyardMcpNodeHandler(services: Services) {
  const handler = createMcpHandler(() => {
    const server = new McpServer({
      name: "scrapyard-harness",
      version: HARNESS_VERSION,
    });

    server.registerTool(
      "scrapyard_list_plugins",
      {
        description: "List Agent Plugins components installed in the Scrapyard control plane.",
        inputSchema: z.object({}),
      },
      async () =>
        mcpResult(
          services.agentPlugins.list().map((plugin) => ({
            name: plugin.manifest.name,
            version: plugin.manifest.version ?? null,
            skills: plugin.skills.map((skill) => skill.name),
            mcpServers: plugin.mcpServers.map((server) => server.name),
          })),
        ),
    );

    server.registerTool(
      "scrapyard_list_skills",
      {
        description: "List progressive-disclosure Agent Skills available for activation.",
        inputSchema: z.object({}),
      },
      async () =>
        mcpResult(
          services.agentPlugins.skillCatalog().map(({ name, description, plugin }) => ({
            name,
            description,
            plugin,
          })),
        ),
    );

    server.registerTool(
      "scrapyard_activate_skill",
      {
        description: "Activate one installed Agent Skill and return its instructions.",
        inputSchema: z.object({ name: z.string().min(1).max(64) }),
      },
      async ({ name }) => mcpResult(services.agentPlugins.activateSkill(name)),
    );

    server.registerTool(
      "scrapyard_task_route",
      {
        description: "Read the planned task route, dependencies, statuses, and active agent runs.",
        inputSchema: z.object({ sessionId: z.string().uuid() }),
      },
      async ({ sessionId }) => mcpResult(services.engine.taskRoute(sessionId)),
    );

    server.registerTool(
      "scrapyard_steer",
      {
        description: "Append an explicit steering instruction to an active Scrapyard session.",
        inputSchema: z.object({
          sessionId: z.string().uuid(),
          content: z.string().min(1).max(20_000),
        }),
      },
      async ({ sessionId, content }) =>
        mcpResult(await services.engine.steer(sessionId, content, "OPEN_WEBUI")),
    );

    server.registerTool(
      "scrapyard_act",
      {
        description:
          "Execute ready ACT tasks through Explorer, independent Coder candidates, and Verifier.",
        inputSchema: z.object({ sessionId: z.string().uuid() }),
      },
      async ({ sessionId }) => mcpResult(await services.multiAgent.executeReadyTasks(sessionId)),
    );

    server.registerTool(
      "scrapyard_apply_patch",
      {
        description: "Apply one policy-gated unified diff to an approved ACT session worktree.",
        inputSchema: z.object({
          sessionId: z.string().uuid(),
          patch: z.string().min(1).max(1_000_000),
        }),
      },
      async ({ sessionId, patch }) => mcpResult(await services.engine.applyPatch(sessionId, patch)),
    );

    server.registerTool(
      "scrapyard_lsp_providers",
      {
        description: "List registered LSP providers, languages, operations, and routing priority.",
        inputSchema: z.object({}),
      },
      async () => mcpResult(services.lspProviders.catalog()),
    );

    return server;
  });

  return toNodeHandler(handler);
}

function mcpResult(value: unknown) {
  const structured =
    value !== null && typeof value === "object" ? (value as Record<string, unknown>) : { value };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
    structuredContent: structured,
  };
}
