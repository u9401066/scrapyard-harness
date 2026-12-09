import { randomUUID } from "node:crypto";
import type { ToolScope } from "@scrapyard/plugins";
import { z } from "zod";
import type { ExternalCapabilityProvider } from "../plugins/core-plugins.js";

const serverSchema = z
  .object({
    name: z.string().min(1),
    url: z.string().url(),
    tools: z.array(z.string().min(1)).optional(),
  })
  .strict();

const responseSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: z.union([z.string(), z.number()]),
    result: z.unknown().optional(),
    error: z
      .object({
        code: z.number().int(),
        message: z.string(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export class McpHub implements ExternalCapabilityProvider {
  private readonly servers: Map<string, z.infer<typeof serverSchema>>;

  constructor(
    configJson: string,
    private readonly timeoutSeconds = 30,
  ) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(configJson);
    } catch (error) {
      throw new Error(`invalid MCP server configuration: ${errorMessage(error)}`);
    }
    const servers = z.array(serverSchema).parse(decoded);
    this.servers = new Map(servers.map((server) => [server.name, server]));
  }

  listServers(): string[] {
    return [...this.servers.keys()].sort();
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
      throw new Error(`MCP server ${JSON.stringify(serverName)} is not configured`);
    }
    if (server.tools && !server.tools.includes(method)) {
      throw new Error(
        `MCP tool ${JSON.stringify(method)} is not allowlisted for ${JSON.stringify(serverName)}`,
      );
    }
    const response = await fetch(server.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(this.timeoutSeconds * 1_000),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: randomUUID(),
        method: "tools/call",
        params: {
          name: method,
          arguments:
            parameters.arguments &&
            typeof parameters.arguments === "object" &&
            !Array.isArray(parameters.arguments)
              ? parameters.arguments
              : {},
        },
      }),
    }).catch((error) => {
      throw new Error(
        `MCP server ${JSON.stringify(serverName)} request failed: ${errorMessage(error)}`,
      );
    });
    if (!response.ok) {
      throw new Error(`MCP server ${JSON.stringify(serverName)} returned HTTP ${response.status}`);
    }
    const decoded = responseSchema.safeParse(await response.json());
    if (!decoded.success) {
      throw new Error(
        `MCP server ${JSON.stringify(serverName)} returned an invalid response: ${decoded.error.message}`,
      );
    }
    if (decoded.data.error) {
      throw new Error(`MCP tool ${JSON.stringify(method)} failed: ${decoded.data.error.message}`);
    }
    return decoded.data.result;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
