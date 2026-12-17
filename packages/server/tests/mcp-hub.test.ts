import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { AgentPluginRegistry } from "@scrapyard/plugins";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/http/app.js";
import { McpHub } from "../src/mcp/hub.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

describe("MCP interoperability", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("[mcp.http] serves Scrapyard over standard Streamable HTTP MCP", async () => {
    const app = createApp(fixture.settings, new FakePlanningModel());
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const client = new Client({ name: "scrapyard-mcp-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${address}/mcp`)));
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "scrapyard_list_plugins",
        "scrapyard_list_skills",
        "scrapyard_task_route",
      ]),
    );
    const skills = await client.callTool({
      name: "scrapyard_list_skills",
      arguments: {},
    });
    expect(skills.isError).not.toBe(true);
    expect(skills.structuredContent).toEqual(
      expect.objectContaining({
        result: expect.arrayContaining([
          expect.objectContaining({ name: "filesystem" }),
          expect.objectContaining({ name: "mcp" }),
        ]),
      }),
    );
    await client.close();
    await app.close();
  });

  it("[mcp.scope] turns an installed mcp.json server into a scoped DSH capability", async () => {
    const app = createApp(fixture.settings, new FakePlanningModel());
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const hub = new McpHub(
      JSON.stringify([
        {
          name: "self",
          url: `${address}/mcp`,
          tools: ["scrapyard_list_plugins"],
        },
      ]),
    );
    app.services.capabilityRouter.setProvider("mcp", hub);
    const session = await app.services.engine.createSession("demo");
    const runId = app.services.store.createAgentRun({
      sessionId: session.id,
      role: "custom",
      modelId: "mcp-test",
      worktreePath: session.worktreePath,
    });
    const scoped = app.services.pluginBus.scoped({
      sessionId: session.id,
      agentRunId: runId,
      role: "custom",
      groups: ["mcp"],
    });
    const result = await scoped.execute(
      {
        id: randomUUID(),
        name: "mcp.call",
        group: "mcp",
        arguments: {
          method: "scrapyard_list_plugins",
          parameters: { server: "self", arguments: {} },
        },
      },
      {
        sessionId: session.id,
        agentRunId: runId,
        objective: "list plugins",
        systemPrompt: "test",
        observations: [],
        artifacts: {},
      },
    );
    expect(result).toMatchObject({
      structuredContent: {
        result: expect.arrayContaining([expect.objectContaining({ name: "scrapyard-core" })]),
      },
    });
    await hub.close();
    await app.close();
  });

  it("[mcp.stdio] installs an Agent Plugin stdio MCP server without changing core code", async () => {
    const pluginRoot = path.join(fixture.root, "plugins", "echo-plugin");
    await fs.mkdir(pluginRoot, { recursive: true });
    await fs.writeFile(
      path.join(pluginRoot, "plugin.json"),
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name: "echo-plugin",
        version: "1.0.0",
        license: "Apache-2.0",
      }),
    );
    await fs.writeFile(
      path.join(pluginRoot, "mcp.json"),
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
        mcpServers: {
          echoer: {
            type: "stdio",
            command: "node",
            args: [
              "--import",
              path.join(process.cwd(), "node_modules/tsx/dist/loader.mjs"),
              "$" + "{PLUGIN_ROOT}/mcp-server.ts",
            ],
            cwd: "$" + "{PLUGIN_ROOT}",
          },
        },
      }),
    );
    await fs.writeFile(path.join(pluginRoot, "mcp-server.ts"), STDIO_MCP_SERVER);
    const plugins = new AgentPluginRegistry();
    plugins.loadPath(pluginRoot);
    const hub = new McpHub("[]", fixture.settings.pluginDataDir);
    hub.registerPlugins(plugins);
    const result = await hub.call(
      "mcp",
      "echo",
      { server: "echo-plugin/echoer", arguments: { text: "plugin" } },
      {
        sessionId: randomUUID(),
        agentRunId: randomUUID(),
        role: "custom",
        groups: ["mcp"],
      },
    );
    expect(result).toMatchObject({
      content: [{ type: "text", text: "plugin" }],
    });
    await hub.close();
  });
});

const STDIO_MCP_SERVER = String.raw`
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString();
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    const request = JSON.parse(line);
    if (request.id !== undefined) {
      let result;
      if (request.method === "initialize") {
        result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fixture-mcp", version: "1.0.0" } };
      } else if (request.method === "tools/list") {
        result = { tools: [{ name: "echo", description: "Echo text", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }] };
      } else if (request.method === "tools/call") {
        result = { content: [{ type: "text", text: request.params.arguments.text }] };
      } else {
        result = {};
      }
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
    }
    newline = buffer.indexOf("\n");
  }
});
`;
