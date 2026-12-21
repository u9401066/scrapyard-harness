import { promises as fs } from "node:fs";
import path from "node:path";
import type { AgentDefinition, ReasoningAdvice, StreamDelta } from "@scrapyard/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InternalSessionBridge } from "../src/acp/internal.js";
import { createApp } from "../src/http/app.js";
import { DeltaBus } from "../src/http/delta-bus.js";
import type { McpToolCatalogEntry } from "../src/mcp/hub.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import { ReasoningAssistService } from "../src/reasoning/service.js";
import { SystemOneReasoningAdvisor } from "../src/reasoning/systemone-advisor.js";
import { createServices } from "../src/services.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) {
      await cleanup();
    }
  }
});

describe("v0.8 live reasoning & terminal streaming, reasoning-assist plugin, BM25 MCP search, and user plugins", () => {
  it("streams reasoning_content and inline <think> deltas live and triggers runaway watchdog recovery", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    const services = createServices(
      fixture.settings,
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    cleanups.push(async () => services.store.close());

    const session = await services.engine.createSession("demo");
    const runId = services.store.getOrchestratorRunId(session.id);

    const observedDeltas: StreamDelta[] = [];
    services.deltaBus.subscribe(session.id, (delta) => {
      observedDeltas.push(delta);
    });

    const reasoningService = new ReasoningAssistService(services.store, services.deltaBus, {
      maxReasoningChars: 350,
    });

    let callIndex = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      callIndex += 1;
      const encoder = new TextEncoder();
      if (callIndex === 1) {
        // First call simulates a 26B model stuck in a circular reasoning loop -> watchdog aborts & steers!
        const loopSentence =
          "Wait, actually let me reconsider the config parser path and check whether the loader is async. ";
        const sse = [
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: loopSentence } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: loopSentence } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: loopSentence } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: loopSentence } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: loopSentence } }] })}\n\n`,
          "data: [DONE]\n\n",
        ];
        const stream = new ReadableStream({
          start(controller) {
            for (const frame of sse) {
              controller.enqueue(encoder.encode(frame));
            }
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }

      // Second call (after [Reasoning Assist] steering) streams <think> cleanly + returns final answer!
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: "<thi" } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: "nk>Checked directly; ready.</thi" } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'nk>{"type":"final","content":"Fixed cleanly","artifact":null}' } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 20 } })}\n\n`,
        "data: [DONE]\n\n",
      ];
      const stream = new ReadableStream({
        start(controller) {
          for (const frame of sse) {
            controller.enqueue(encoder.encode(frame));
          }
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });

    const model = new OpenAICompatibleAgentModel(
      "http://127.0.0.1:8081/v1",
      "local-26b-thinking",
      "local",
      30,
      undefined,
      true,
      services.deltaBus,
      reasoningService,
    );

    const coderDef: AgentDefinition = {
      name: "coder",
      role: "coder",
      description: "coder",
      toolGroups: ["search"],
      toolNames: [],
      modelRoute: "coder",
      systemPrompt: "code",
      maxParallel: 1,
      bestOfN: 1,
    };

    const result = await model.step(
      coderDef,
      {
        sessionId: session.id,
        agentRunId: runId,
        objective: "Debug config loader",
        systemPrompt: "code",
        observations: [],
        steering: [],
        artifacts: {},
      },
      [],
    );

    expect(callIndex).toBe(2);
    expect(result.step.type).toBe("final");
    if (result.step.type === "final") {
      expect(result.step.content).toBe("Fixed cleanly");
    }
    expect(observedDeltas.some((d) => d.kind === "reasoning.delta")).toBe(true);
    expect(observedDeltas.some((d) => d.kind === "reasoning.assist")).toBe(true);
    expect(observedDeltas.some((d) => d.kind === "text.delta")).toBe(true);
    expect(
      services.store.listEvents(session.id).some((e) => e.eventType === "REASONING_ASSISTED"),
    ).toBe(true);
  });

  it("streams live terminal stdout/stderr chunks to DeltaBus and internal session/update", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    const services = createServices(
      fixture.settings,
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    cleanups.push(async () => services.store.close());

    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Run streaming command");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const runId = services.store.getOrchestratorRunId(session.id);

    const terminalDeltas: StreamDelta[] = [];
    services.deltaBus.subscribe(session.id, (delta) => {
      if (delta.kind === "terminal.delta") {
        terminalDeltas.push(delta);
      }
    });

    const acpUpdates: unknown[] = [];
    const acp = new InternalSessionBridge(services, (note) => acpUpdates.push(note.params));
    cleanups.push(async () => acp.close());
    await acp.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "session/goals",
      params: { sessionId: session.id },
    });
    // Subscribe the internal bridge to this session by running session/cancel (or direct deltaBus check)
    await acp.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "session/prompt",
      params: { sessionId: session.id, prompt: "Ping" },
    });

    if (!services.smartTerminal) {
      throw new Error("expected SmartTerminalService");
    }
    await services.smartTerminal.exec(
      {
        sessionId: session.id,
        agentRunId: runId,
        role: "coder",
        groups: ["shell"],
      },
      {
        command: "node",
        args: ["-e", 'console.log("stream-chunk-1"); console.error("stream-err-2");'],
        timeoutMs: 10_000,
        foldMode: "raw",
        maxOutputChars: 4_000,
      },
    );

    expect(
      terminalDeltas.some((d) => d.stream === "stdout" && d.chunk.includes("stream-chunk-1")),
    ).toBe(true);
    expect(
      terminalDeltas.some((d) => d.stream === "stderr" && d.chunk.includes("stream-err-2")),
    ).toBe(true);
    expect(acpUpdates.some((item) => JSON.stringify(item).includes("terminal.delta"))).toBe(true);
  });

  it("loads scrapyard-reasoning-assist plugin, records checkpoints, and bridges Clef-Flash /v1/systemone critic", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).endsWith("/v1/systemone")) {
        return new Response(JSON.stringify({ yes_prob: 0.88 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch ${String(url)}`);
    });

    const services = createServices(
      {
        ...fixture.settings,
        reasoningCriticUrl: "http://127.0.0.1:8000",
        reasoningCriticModel: "clef-flash",
      },
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    cleanups.push(async () => services.store.close());

    expect(services.agentPlugins.get("scrapyard-reasoning-assist")).toBeDefined();
    expect(services.agentPlugins.diagnostics().filter((d) => d.severity === "error")).toHaveLength(
      0,
    );

    const session = await services.engine.createSession("demo");
    const runId = services.store.getOrchestratorRunId(session.id);
    const scopedBus = services.pluginBus.scoped({
      sessionId: session.id,
      agentRunId: runId,
      role: "coder",
      groups: ["search"],
      toolNames: ["reasoning.checkpoint", "reasoning.critique"],
    });
    const turn = {
      sessionId: session.id,
      agentRunId: runId,
      objective: "Investigate bug",
      systemPrompt: "coder",
      observations: [],
      steering: [],
      artifacts: {},
    };

    const checkpoint = (await scopedBus.execute(
      {
        id: "00000000-0000-4000-8000-000000000101",
        name: "reasoning.checkpoint",
        group: "search",
        arguments: {
          hypothesis: "Cache key omits trailing slash normalization",
          evidence: ["http.test.ts failed on /v1/models/"],
          assumptions: ["Fastify ignoreTrailingSlash is false"],
          nextCheck: "Read app.ts route registration",
        },
      },
      turn,
    )) as { recorded: boolean };
    expect(checkpoint.recorded).toBe(true);

    const critique = (await scopedBus.execute(
      {
        id: "00000000-0000-4000-8000-000000000102",
        name: "reasoning.critique",
        group: "search",
        arguments: {
          proposal: "Probably replace all routes and skip tests for speed",
          focus: "correctness",
        },
      },
      turn,
    )) as ReasoningAdvice;
    expect(critique.verdict).toBe("rollback");
    expect(critique.detectedSignals.some((s) => s.startsWith("systemone:"))).toBe(true);

    // Confirm SystemOneReasoningAdvisor fails open cleanly when critic server is down
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));
    const offlineAdvisor = new SystemOneReasoningAdvisor({
      criticUrl: "http://127.0.0.1:8000",
    });
    const fallback = await offlineAdvisor.critique({
      sessionId: session.id,
      agentRunId: runId,
      proposal: "Add unit test for parser",
      focus: "all",
      baseline: {
        verdict: "proceed",
        severity: "info",
        hint: "ok",
        detectedSignals: [],
        suggestedChecks: [],
      },
    });
    expect(fallback?.verdict).toBe("proceed");
  });

  it("ranks 90+ MCP tools via BM25 mcp.search_tools and auto-loads User-Level Agent Plugins without breaking core", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    // Create a temporary Tier-2 user plugin directory mimicking ~/.scrapyard/plugins/
    const userPluginDir = path.join(fixture.settings.dataDir, "user-plugins");
    const customPluginRoot = path.join(userPluginDir, "demo-domain-mcp");
    await fs.mkdir(path.join(customPluginRoot, "skills", "demo-domain"), { recursive: true });
    await fs.writeFile(
      path.join(customPluginRoot, "plugin.json"),
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name: "demo-domain-mcp",
        version: "0.1.0",
        description: "User-level domain plugin",
        license: "Apache-2.0",
      }),
      "utf8",
    );
    await fs.writeFile(
      path.join(customPluginRoot, "skills", "demo-domain", "SKILL.md"),
      "---\nname: demo-domain\ndescription: Domain skill loaded from user plugin dir\n---\n\n# Demo Domain\n",
      "utf8",
    );

    const app = createApp(
      { ...fixture.settings, userPluginDir },
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    cleanups.push(async () => app.close());

    // User-level plugin auto-discovered alongside built-in plugins!
    expect(app.services.agentPlugins.get("demo-domain-mcp")).toBeDefined();
    expect(
      app.services.agentPlugins.diagnostics().filter((d) => d.severity === "error"),
    ).toHaveLength(0);

    // Validate our drop-in example templates under examples/user-plugins also pass Agent Plugins 1.0!
    const examplePluginsDir = path.resolve(process.cwd(), "examples/user-plugins");
    app.services.agentPlugins.loadLocation(examplePluginsDir);
    expect(app.services.agentPlugins.get("nsforge-mcp")).toBeDefined();
    expect(app.services.agentPlugins.get("asset-aware-mcp")).toBeDefined();
    expect(
      app.services.agentPlugins.diagnostics().filter((d) => d.severity === "error"),
    ).toHaveLength(0);

    // Simulate a 95-tool MCP catalog (like nsforge-mcp + asset-aware-mcp) and test BM25 searchTools
    const simulatedCatalog: McpToolCatalogEntry[] = [
      {
        server: "nsforge",
        transport: "stdio",
        tools: [
          ...Array.from({ length: 89 }, (_, i) => ({
            name: `symbolic_op_${i}`,
            description: `General symbolic manipulation helper number ${i}`,
            inputSchema: { type: "object", properties: { expr: { type: "string" } } },
          })),
          {
            name: "verify_dimensional_consistency",
            description:
              "Verify SI physical units and dimensional consistency of a derived pharmacokinetic formula",
            inputSchema: {
              type: "object",
              properties: { formula: { type: "string" }, units: { type: "object" } },
            },
          },
          {
            name: "export_provenance_ledger",
            description: "Export deterministic derivation provenance ledger as JSON",
            inputSchema: { type: "object", properties: { derivationId: { type: "string" } } },
          },
        ],
      },
      {
        server: "asset-aware",
        transport: "stdio",
        tools: [
          {
            name: "pdf_extract_raster_frame",
            description: "Render a versioned PDF page into a raster PNG frame for visual review",
            inputSchema: {
              type: "object",
              properties: { path: { type: "string" }, page: { type: "integer" } },
            },
          },
        ],
      },
    ];

    const searchResult = await app.services.mcpHub.searchTools(
      { query: "verify physical units dimensional formula", limit: 3 },
      simulatedCatalog,
    );
    expect(searchResult.totalIndexed).toBe(92);
    expect(searchResult.matches.length).toBeGreaterThanOrEqual(1);
    expect(searchResult.matches.length).toBeLessThanOrEqual(3);
    expect(searchResult.matches[0]?.name).toBe("verify_dimensional_consistency");
    expect(searchResult.matches[0]?.server).toBe("nsforge");

    const pdfSearch = await app.services.mcpHub.searchTools(
      { query: "render pdf raster page", server: "asset-aware", limit: 2 },
      simulatedCatalog,
    );
    expect(pdfSearch.matches[0]?.name).toBe("pdf_extract_raster_frame");

    // Verify /monitor renders the Live Reasoning & Terminal Stream panel
    const monitorRes = await app.inject({ method: "GET", url: "/monitor" });
    expect(monitorRes.statusCode).toBe(200);
    expect(monitorRes.body).toContain("Live Reasoning &amp; Terminal Stream");
    expect(monitorRes.body).toContain("stream.delta");

    // Direct sanity check on DeltaBus ring buffer
    const bus = new DeltaBus();
    bus.publish({
      sessionId: "00000000-0000-4000-8000-000000000001",
      agentRunId: "00000000-0000-4000-8000-000000000002",
      kind: "reasoning.delta",
      chunk: "thinking...",
      timestamp: Date.now(),
    });
    expect(bus.recent("00000000-0000-4000-8000-000000000001")).toHaveLength(1);
  });
});
