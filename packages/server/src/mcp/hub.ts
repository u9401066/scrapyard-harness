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
import { HARNESS_VERSION, type WorkspaceIntegrations } from "@scrapyard/protocol";
import { z } from "zod";
import { localFetch, localUrl } from "../local-network.js";
import type { ExternalCapabilityProvider } from "../plugins/core-plugins.js";
import { offlineCommand } from "../terminal/offline.js";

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
  private readonly connecting = new Map<string, Promise<Connection>>();
  private restrictions: (sessionId: string) => ReadonlySet<string> = () => new Set();
  setSessionRestrictions(restrictions: (sessionId: string) => ReadonlySet<string>) {
    this.restrictions = restrictions;
  }

  // The browser reads the current hub state without starting any process or making network calls.
  overview(disabled: ReadonlySet<string>): WorkspaceIntegrations["mcp"] {
    return [...this.servers.values()].map(({ id, pluginName, configuration, allowedTools }) => {
      const connection = this.connections.get(id);
      const status =
        configuration.type === "sse"
          ? "unsupported"
          : this.failures.has(id)
            ? "failed"
            : connection
              ? "connected"
              : "idle";
      return {
        id,
        plugin: pluginName,
        transport: configuration.type,
        enabled: !disabled.has(id),
        status,
        tools:
          status === "connected" && !disabled.has(id)
            ? [...(connection?.tools ?? [])]
                .filter((name) => !allowedTools || allowedTools.includes(name))
                .sort()
            : [],
      };
    });
  }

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

  async catalog(
    select: (serverId: string) => boolean = () => true,
  ): Promise<McpToolCatalogEntry[]> {
    const catalog: McpToolCatalogEntry[] = [];
    for (const server of this.servers.values()) {
      if (!select(server.id)) continue;
      if (server.configuration.type === "sse") {
        this.failures.set(server.id, "legacy SSE transport is configured but unsupported");
        continue;
      }
      try {
        const connection = await this.connect(server);
        const { tools } = await connection.client.listTools();
        connection.tools = new Set(tools.map((tool) => tool.name));
        if (!select(server.id)) continue;
        catalog.push({
          server: server.id,
          transport: server.configuration.type,
          tools: tools
            .filter((t) => !server.allowedTools || server.allowedTools.includes(t.name))
            .map((tool) => ({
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

  async searchTools(
    input: { query: string; server?: string; limit?: number },
    catalogOverride?: readonly McpToolCatalogEntry[],
  ): Promise<{
    query: string;
    totalIndexed: number;
    matches: {
      server: string;
      name: string;
      score: number;
      description: string;
      inputSchema: unknown;
    }[];
  }> {
    const catalog = catalogOverride ? [...catalogOverride] : await this.catalog();
    const docs: {
      server: string;
      name: string;
      description: string;
      inputSchema: unknown;
      tokens: string[];
    }[] = [];

    for (const entry of catalog) {
      if (input.server && entry.server !== input.server) {
        continue;
      }
      const allowed = this.servers.get(entry.server)?.allowedTools;
      for (const tool of entry.tools) {
        if (allowed && !allowed.includes(tool.name)) continue;
        const schemaKeys = extractSchemaKeys(tool.inputSchema);
        const text = `${entry.server} ${tool.name} ${tool.description ?? ""} ${schemaKeys.join(" ")}`;
        docs.push({
          server: entry.server,
          name: tool.name,
          description: tool.description ?? "",
          inputSchema: tool.inputSchema,
          tokens: tokenize(text),
        });
      }
    }

    const queryTokens = tokenize(input.query);
    if (docs.length === 0 || queryTokens.length === 0) {
      return { query: input.query, totalIndexed: docs.length, matches: [] };
    }

    const avgLen = docs.reduce((sum, doc) => sum + doc.tokens.length, 0) / docs.length || 1;
    const df = new Map<string, number>();
    for (const doc of docs) {
      for (const token of new Set(doc.tokens)) {
        df.set(token, (df.get(token) ?? 0) + 1);
      }
    }

    const k1 = 1.5;
    const b = 0.75;
    const scored = docs
      .map((doc) => {
        const tf = new Map<string, number>();
        for (const token of doc.tokens) {
          tf.set(token, (tf.get(token) ?? 0) + 1);
        }
        let score = 0;
        for (const qt of queryTokens) {
          const freq = tf.get(qt) ?? 0;
          if (freq === 0) {
            continue;
          }
          const docFreq = df.get(qt) ?? 0;
          const idf = Math.log(1 + (docs.length - docFreq + 0.5) / (docFreq + 0.5));
          score +=
            idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + (b * doc.tokens.length) / avgLen)));
        }
        // Small exact-name bonus so tool-name queries rank deterministically at the top.
        if (doc.name.toLowerCase().includes(input.query.toLowerCase())) {
          score += 2;
        }
        return {
          server: doc.server,
          name: doc.name,
          score: Number(score.toFixed(4)),
          description: doc.description,
          inputSchema: doc.inputSchema,
        };
      })
      .filter((item) => item.score > 0)
      .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name));

    const limit = Math.max(1, Math.min(15, input.limit ?? 5));
    return {
      query: input.query,
      totalIndexed: docs.length,
      matches: scored.slice(0, limit),
    };
  }

  async call(
    capability: "lsp" | "mcp",
    method: string,
    parameters: Record<string, unknown>,
    scope: ToolScope,
  ): Promise<unknown> {
    if (capability !== "mcp") {
      throw new Error("MCP hub cannot execute non-MCP capabilities");
    }
    const blocked = (id: string) => this.restrictions(scope.sessionId).has(id);
    if (method === "__search_tools__") {
      const query = typeof parameters.query === "string" ? parameters.query : "";
      const server = typeof parameters.server === "string" ? parameters.server : undefined;
      const limit = typeof parameters.limit === "number" ? parameters.limit : 5;
      const catalog = await this.catalog((id) => (!server || id === server) && !blocked(id));
      return this.searchTools(
        { query, ...(server ? { server } : {}), limit },
        catalog.filter((entry) => !blocked(entry.server)),
      );
    }
    const serverName = parameters.server;
    if (typeof serverName !== "string" || !serverName) {
      throw new Error("MCP call requires a server name");
    }
    if (blocked(serverName)) throw new Error("MCP server disabled in this session");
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
    if (blocked(serverName)) throw new Error("MCP server disabled in this session");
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
    await Promise.allSettled([...this.connecting.values()]);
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
    const pending = this.connecting.get(server.id);
    if (pending) return pending;
    const opening = this.open(server);
    this.connecting.set(server.id, opening);
    try {
      return await opening;
    } finally {
      this.connecting.delete(server.id);
    }
  }
  private async open(server: RegisteredMcpServer): Promise<Connection> {
    const transport = await this.transport(server);
    const client = new Client({
      name: "scrapyard-harness",
      version: HARNESS_VERSION,
    });
    try {
      client.onclose = () => {
        if (this.connections.get(server.id)?.client === client) this.connections.delete(server.id);
      };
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
      const endpoint = localUrl(configuration.url, "loopback");
      return new StreamableHTTPClientTransport(endpoint, {
        fetch: (input, init) => localFetch(input, init, endpoint.origin),
        requestInit: {
          redirect: "error",
          ...(configuration.headers ? { headers: configuration.headers } : {}),
        },
      });
    }
    if (configuration.type === "sse") {
      throw new Error(`legacy SSE MCP transport is not enabled for ${JSON.stringify(server.id)}`);
    }
    if (!server.pluginRoot || !server.pluginDataDir) {
      throw new Error("stdio MCP configuration requires a plugin root");
    }
    await fs.mkdir(server.pluginDataDir, { recursive: true });
    const { pluginRoot, pluginDataDir } = server;
    const [command, ...args] = offlineCommand(
      resolveCommand(pluginRoot, configuration.command),
      (configuration.args ?? []).map((arg) => expandPlaceholders(arg, pluginRoot, pluginDataDir)),
    );
    return new StdioClientTransport({
      command,
      args,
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

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2);
}

function extractSchemaKeys(schema: unknown): string[] {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return [];
  }
  const properties = (schema as Record<string, unknown>).properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
    return [];
  }
  return Object.keys(properties as Record<string, unknown>);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
