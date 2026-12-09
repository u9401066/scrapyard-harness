import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServices } from "../src/services.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

describe("McpHub", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("routes only allowlisted MCP tools through a scoped JSON-RPC call", async () => {
    let received: Record<string, unknown> | null = null;
    const server = createServer((request, response) => {
      void readJson(request).then((body) => {
        received = body;
        jsonResponse(response, {
          jsonrpc: "2.0",
          id: body.id,
          result: { echoed: (body.params as Record<string, unknown>).name },
        });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("MCP test server did not bind a TCP port");
    }
    const settings = {
      ...fixture.settings,
      mcpServersJson: JSON.stringify([
        {
          name: "test-mcp",
          url: `http://127.0.0.1:${address.port}/mcp`,
          tools: ["echo"],
        },
      ]),
    };
    const services = createServices(settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    const runId = services.store.createAgentRun({
      sessionId: session.id,
      role: "custom",
      modelId: "mcp-test",
      worktreePath: session.worktreePath,
    });
    const scoped = services.pluginBus.scoped({
      sessionId: session.id,
      agentRunId: runId,
      role: "custom",
      groups: ["mcp"],
    });
    await expect(
      scoped.execute(
        {
          id: randomUUID(),
          name: "mcp.call",
          group: "mcp",
          arguments: {
            method: "echo",
            parameters: { server: "test-mcp", arguments: { text: "hello" } },
          },
        },
        {
          sessionId: session.id,
          agentRunId: runId,
          objective: "call MCP",
          systemPrompt: "test",
          observations: [],
          artifacts: {},
        },
      ),
    ).resolves.toEqual({ echoed: "echo" });
    expect(received).toMatchObject({
      method: "tools/call",
      params: { name: "echo", arguments: { text: "hello" } },
    });
    await expect(
      scoped.execute(
        {
          id: randomUUID(),
          name: "mcp.call",
          group: "mcp",
          arguments: {
            method: "blocked-tool",
            parameters: { server: "test-mcp" },
          },
        },
        {
          sessionId: session.id,
          agentRunId: runId,
          objective: "blocked MCP",
          systemPrompt: "test",
          observations: [],
          artifacts: {},
        },
      ),
    ).rejects.toThrow(/allowlisted/);
    services.store.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
});

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
}

function jsonResponse(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}
