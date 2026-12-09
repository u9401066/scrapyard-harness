import { promises as fs } from "node:fs";
import path from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
  AgentPluginRegistry,
  LoadedAgentPlugin,
  PortableMcpServer,
  ToolScope,
} from "@scrapyard/plugins";
import { z } from "zod";
import type { ExternalCapabilityProvider } from "../plugins/core-plugins.js";

const legacyServerSchema = z
  .object({
    name: z.string().min(1),
    url: z.string().url(),
    tools: z.array(z.string().min(1)).optional(),
  })
  .strict();

type RegisteredMcpServer = {
  id: string;
  pluginName: string | null;
  pluginRoot: string | null;
  pluginDataDir: string | null;
  configuration: PortableMcpServer;
  allowedTools?: string[];
};

type Connection = {
  client: Client;
  transport: StreamableHTTPClientTransport | StdioClientTransport;
  tools: Set<string>;
};

export type McpToolCatalogEntry = {
  server: string;
  transport: PortableMcpServer["type"];
  tools: {
    name: string;
    description?: string;
    inputSchema: unknown;
  }[];
};

export class McpHub implements ExternalCapabilityProvider {
  private readonly servers = new Map<string, RegisteredMcpServer>();
  private readonly connections = new Map<string, Connection>();
  private readonly failures = new Map<string, string>();

  constructor(
    configJson: string,
    private readonly dataRoot = ".",
  ) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(configJson);
    } catch (error) {
      throw new Error(`invalid MCP server configuration: ${errorMessage(error)}`);
    }
    for (const server of z.array(legacyServerSchema).parse(decoded)) {
      this.servers.set(server.name, {
        id: server.name,
        pluginName: null,
        pluginRoot: null,
        pluginDataDir: null,
        configuration: {
          type: "streamable-http",
          url: server.url,
        },
        ...(server.tools ? { allowedTools: server.tools } : {}),
      });
    }
  }

  registerPlugins(registry: AgentPluginRegistry): void {
    for (const plugin of registry.list()) {
      for (const server of plugin.mcpServers) {
        this.registerPluginServer(plugin, server.name, server.configuration);
      }
    }
  }

  listServers(): string[] {
    return [...this.servers.keys()].sort();
  }

  async catalog(): Promise<McpToolCatalogEntry[]> {
    const catalog: McpToolCatalogEntry[] = [];
    for (const server of this.servers.values()) {
      if (server.configuration.type === "sse") {
        this.failures.set(server.id, "legacy SSE transport is configured but unsupported");
        continue;
      }
      try {
        const connection = await this.connect(server);
        const { tools } = await connection.client.listTools();
        catalog.push({
          server: server.id,
          transport: server.configuration.type,
          tools: tools.map((tool) => ({
            name: tool.name,
            ...(tool.description ? { description: tool.description } : {}),
            inputSchema: tool.inputSchema,
          })),
        });
        this.failures.delete(server.id);
      } catch (error) {
        this.failures.set(server.id, errorMessage(error));
      }
    }
    return catalog;
  }

  async call(
    capability: "lsp" | "mcp",
    method: string,
    parameters: Record<string, unknown>,
    _scope: ToolScope,
  ): Promise<unknown> {
    if (capability !== "mcp") {
      throw new Error("MCP hub cannot execute non-MCP capabilities");
    }
    const serverName = parameters.server;
    if (typeof serverName !== "string" || !serverName) {
      throw new Error("MCP call requires a server name");
    }
    const server = this.servers.get(serverName);
    if (!server) {
      throw new Error(`MCP server ${JSON.stringify(serverName)} is not installed`);
    }
    if (server.allowedTools && !server.allowedTools.includes(method)) {
      throw new Error(
        `MCP tool ${JSON.stringify(method)} is not allowlisted for ${JSON.stringify(serverName)}`,
      );
    }
    const connection = await this.connect(server);
    if (!connection.tools.has(method)) {
      throw new Error(
        `MCP server ${JSON.stringify(serverName)} does not advertise tool ${JSON.stringify(method)}`,
      );
    }
    const result = await connection.client.callTool({
      name: method,
      arguments:
        parameters.arguments &&
        typeof parameters.arguments === "object" &&
        !Array.isArray(parameters.arguments)
          ? (parameters.arguments as Record<string, unknown>)
          : {},
    });
    if (result.isError) {
      const message = result.content
        .filter((content) => content.type === "text")
        .map((content) => content.text)
        .join("\n");
      throw new Error(message || `MCP tool ${JSON.stringify(method)} failed`);
    }
    return {
      content: result.content,
      ...(result.structuredContent !== undefined
        ? { structuredContent: result.structuredContent }
        : {}),
    };
  }

  async close(): Promise<void> {
    const connections = [...this.connections.entries()];
    this.connections.clear();
    await Promise.all(
      connections.map(async ([serverId, connection]) => {
        try {
          if ("terminateSession" in connection.transport) {
            await connection.transport.terminateSession();
          }
        } catch (error) {
          throw new Error(`could not terminate MCP server ${serverId}: ${errorMessage(error)}`);
        } finally {
          await connection.client.close();
        }
      }),
    );
  }

  diagnostics(): { server: string; error: string }[] {
    return [...this.failures].map(([server, error]) => ({ server, error }));
  }

  private registerPluginServer(
    plugin: LoadedAgentPlugin,
    name: string,
    configuration: PortableMcpServer,
  ): void {
    const id = `${plugin.manifest.name}/${name}`;
    this.servers.set(id, {
      id,
      pluginName: plugin.manifest.name,
      pluginRoot: plugin.root,
      pluginDataDir: path.join(this.dataRoot, plugin.manifest.name, name),
      configuration,
    });
  }

  private async connect(server: RegisteredMcpServer): Promise<Connection> {
    const existing = this.connections.get(server.id);
    if (existing) {
      return existing;
    }
    const transport = await this.transport(server);
    const client = new Client({
      name: "scrapyard-harness",
      version: "0.5.0",
    });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      const connection = {
        client,
        transport,
        tools: new Set(tools.map((tool) => tool.name)),
      };
      this.connections.set(server.id, connection);
      return connection;
    } catch (error) {
      try {
        await client.close();
      } catch (closeError) {
        throw new Error(
          `MCP server ${JSON.stringify(server.id)} failed to connect: ${errorMessage(error)}; cleanup also failed: ${errorMessage(closeError)}`,
        );
      }
      throw new Error(
        `MCP server ${JSON.stringify(server.id)} failed to connect: ${errorMessage(error)}`,
      );
    }
  }

  private async transport(
    server: RegisteredMcpServer,
  ): Promise<StreamableHTTPClientTransport | StdioClientTransport> {
    const configuration = server.configuration;
    if (configuration.type === "streamable-http") {
      return new StreamableHTTPClientTransport(new URL(configuration.url), {
        ...(configuration.headers ? { requestInit: { headers: configuration.headers } } : {}),
      });
    }
    if (configuration.type === "sse") {
      throw new Error(`legacy SSE MCP transport is not enabled for ${JSON.stringify(server.id)}`);
    }
    if (!server.pluginRoot || !server.pluginDataDir) {
      throw new Error("stdio MCP configuration requires a plugin root");
    }
    await fs.mkdir(server.pluginDataDir, { recursive: true });
    return new StdioClientTransport({
      command: resolveCommand(server.pluginRoot, configuration.command),
      ...(configuration.args
        ? {
            args: configuration.args.map((argument) =>
              expandPlaceholders(
                argument,
                server.pluginRoot as string,
                server.pluginDataDir as string,
              ),
            ),
          }
        : {}),
      cwd: resolveCwd(configuration.cwd, server.pluginRoot, server.pluginDataDir),
      env: {
        ...getDefaultEnvironment(),
        ...expandedEnvironment(configuration.env, server.pluginRoot, server.pluginDataDir),
        PLUGIN_ROOT: server.pluginRoot,
        PLUGIN_DATA: server.pluginDataDir,
      },
    });
  }
}

function resolveCommand(pluginRoot: string, command: string): string {
  return command.startsWith("./") ? path.resolve(pluginRoot, command.slice(2)) : command;
}

function resolveCwd(cwd: string | undefined, pluginRoot: string, pluginDataDir: string): string {
  if (!cwd) {
    return pluginRoot;
  }
  const expanded = expandPlaceholders(cwd, pluginRoot, pluginDataDir);
  if (cwd.startsWith("./")) {
    return path.resolve(pluginRoot, expanded.slice(2));
  }
  return expanded;
}

function expandedEnvironment(
  environment: Record<string, string> | undefined,
  pluginRoot: string,
  pluginDataDir: string,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(environment ?? {}).map(([key, value]) => [
      key,
      expandPlaceholders(value, pluginRoot, pluginDataDir),
    ]),
  );
}

function expandPlaceholders(value: string, pluginRoot: string, pluginDataDir: string): string {
  return value
    .replaceAll("$" + "{PLUGIN_ROOT}", pluginRoot)
    .replaceAll("$" + "{PLUGIN_DATA}", pluginDataDir);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
