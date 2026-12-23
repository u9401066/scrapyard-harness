import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { type KernelTurn, MicroKernel } from "@scrapyard/kernel";
import type { PluginBus, ToolScope } from "@scrapyard/plugins";
import type { AgentDefinition, PlanSpec, ToolGroup } from "@scrapyard/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareFuzzyPatch } from "../src/code-mutate/fuzzy-patch.js";
import { type GhCommandRunner, GithubCollaborationService } from "../src/github/service.js";
import { createApp } from "../src/http/app.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import { RoutedAgentModel } from "../src/model/router.js";
import type { AgentModel, AgentStepGeneration, AgentToolDescriptor } from "../src/model/types.js";
import { createServices } from "../src/services.js";
import { parseTestSummary } from "../src/terminal/test-parser.js";
import { createPlan, FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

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

function callTool(
  bus: PluginBus,
  scope: ToolScope,
  group: ToolGroup,
  name: string,
  arguments_: Record<string, unknown>,
): Promise<unknown> {
  return bus.scoped(scope).execute(
    {
      id: randomUUID(),
      name,
      group,
      arguments: arguments_,
    },
    {
      sessionId: scope.sessionId,
      agentRunId: scope.agentRunId,
      objective: "test",
      systemPrompt: "test",
      observations: [],
      artifacts: {},
    },
  );
}

describe("v0.4 coding loop, plugins, and git/github workflows", () => {
  it("chains multi-task session branch commits so Task 2 Coder sees Task 1 edits", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    const task1Id = randomUUID();
    const task2Id = randomUUID();
    const multiTaskPlan: PlanSpec = {
      objective: "Add alpha helper then consume it from beta",
      summary: "Two sequential tasks sharing the session branch.",
      tasks: [
        {
          id: task1Id,
          title: "Create alpha.txt",
          verification: "alpha.txt exists",
        },
        {
          id: task2Id,
          title: "Create beta.txt referencing alpha.txt",
          verification: "beta.txt includes alpha.txt content",
        },
      ],
    };

    const sawAlphaInTask2: string[] = [];
    const model: AgentModel = {
      modelId: "multi-task-continuity-model",
      async step(
        definition: AgentDefinition,
        turn: KernelTurn,
        _tools: readonly AgentToolDescriptor[],
      ): Promise<AgentStepGeneration> {
        if (definition.role === "explorer") {
          return {
            step: { type: "final", content: "explored", artifact: { summary: "ok" } },
            promptTokens: 30,
            cachedTokens: 10,
            completionTokens: 10,
          };
        }
        if (definition.role === "verifier") {
          return {
            step: {
              type: "final",
              content: "verified",
              artifact: { approved: true, reason: "ok" },
            },
            promptTokens: 30,
            cachedTokens: 10,
            completionTokens: 10,
          };
        }
        const isTask1 = String(turn.artifacts.taskTitle ?? "").includes("Create alpha.txt");
        if (isTask1) {
          const patch = [
            "diff --git a/alpha.txt b/alpha.txt",
            "new file mode 100644",
            "--- /dev/null",
            "+++ b/alpha.txt",
            "@@ -0,0 +1 @@",
            "+alpha-v1",
            "",
          ].join("\n");
          return {
            step: { type: "final", content: patch, artifact: { patch } },
            promptTokens: 40,
            cachedTokens: 10,
            completionTokens: 20,
          };
        }
        if (turn.observations.length === 0) {
          return {
            step: {
              type: "tool",
              call: {
                id: randomUUID(),
                name: "filesystem.read_file",
                group: "filesystem",
                arguments: { path: "alpha.txt" },
              },
            },
            promptTokens: 40,
            cachedTokens: 10,
            completionTokens: 15,
          };
        }
        const alphaContent = String(turn.observations[0]?.output ?? "").trim();
        sawAlphaInTask2.push(alphaContent);
        const patch = [
          "diff --git a/beta.txt b/beta.txt",
          "new file mode 100644",
          "--- /dev/null",
          "+++ b/beta.txt",
          "@@ -0,0 +1 @@",
          `+from:${alphaContent}`,
          "",
        ].join("\n");
        return {
          step: { type: "final", content: patch, artifact: { patch } },
          promptTokens: 40,
          cachedTokens: 10,
          completionTokens: 20,
        };
      },
    };

    const services = createServices(fixture.settings, new FakePlanningModel(), model);
    cleanups.push(async () => services.store.close());

    const session = await services.engine.createSession("demo");
    await services.engine.submitPlan(session.id, multiTaskPlan);
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );

    const result = await services.multiAgent.executeReadyTasks(session.id);
    expect(result.completedTaskIds).toEqual([task1Id, task2Id]);
    expect(result.blockedTaskIds).toEqual([]);
    expect(sawAlphaInTask2.length).toBeGreaterThan(0);
    expect(sawAlphaInTask2.every((value) => value === "alpha-v1")).toBe(true);
    expect(await fs.readFile(path.join(session.worktreePath, "beta.txt"), "utf8")).toBe(
      "from:alpha-v1\n",
    );
  });

  it("executes read-only tool batches in parallel, guards doom loops, supports steering & abort", async () => {
    const active = { count: 0, maxConcurrent: 0 };
    const seenSteering: string[][] = [];
    let stepNum = 0;
    let injected = false;

    const kernel = new MicroKernel(
      {
        async next(turn) {
          stepNum += 1;
          seenSteering.push([...(turn.steering ?? [])]);
          if (stepNum === 1) {
            const firstCall = {
              id: randomUUID(),
              name: "read.a",
              group: "search" as const,
              arguments: { id: 1 },
            };
            const secondCall = {
              id: randomUUID(),
              name: "read.b",
              group: "search" as const,
              arguments: { id: 2 },
            };
            return {
              type: "tool",
              call: firstCall,
              calls: [firstCall, secondCall],
            };
          }
          if (stepNum <= 4) {
            return {
              type: "tool",
              call: {
                id: randomUUID(),
                name: "flaky",
                group: "shell",
                arguments: { key: "same" },
              },
            };
          }
          return { type: "final", content: "recovered after doom-loop guard", artifact: null };
        },
      },
      {
        has: () => true,
        isReadOnly: (name) => name.startsWith("read."),
        async execute(call) {
          if (call.name.startsWith("read.")) {
            active.count += 1;
            active.maxConcurrent = Math.max(active.maxConcurrent, active.count);
            await new Promise((resolve) => setTimeout(resolve, 25));
            active.count -= 1;
            return { ok: true, tool: call.name };
          }
          throw new Error("deterministic failure");
        },
      },
      {
        maxSteps: 6,
        doomLoopThreshold: 2,
        onBeforeStep: () => {
          if (stepNum === 1 && !injected) {
            injected = true;
            return ["user steering mid-loop"];
          }
          return [];
        },
      },
    );

    const outcome = await kernel.run({
      sessionId: randomUUID(),
      agentRunId: randomUUID(),
      objective: "task",
      systemPrompt: "prefix",
      artifacts: {},
    });

    expect(active.maxConcurrent).toBe(2);
    expect(outcome.observations[0]?.stepIndex).toBe(1);
    expect(outcome.observations[1]?.stepIndex).toBe(1);
    expect(seenSteering[1]).toContain("user steering mid-loop");
    const blockedObs = outcome.observations.find(
      (obs) => !obs.ok && typeof obs.error === "string" && obs.error.includes("doom-loop guard"),
    );
    expect(blockedObs).toBeDefined();
    expect(outcome.content).toBe("recovered after doom-loop guard");

    const controller = new AbortController();
    controller.abort();
    const abortable = new MicroKernel(
      {
        async next() {
          return { type: "final", content: "never", artifact: null };
        },
      },
      {
        has: () => false,
        async execute() {
          return null;
        },
      },
      { signal: controller.signal },
    );
    await expect(
      abortable.run({
        sessionId: randomUUID(),
        agentRunId: randomUUID(),
        objective: "task",
        systemPrompt: "prefix",
        artifacts: {},
      }),
    ).rejects.toThrow(/aborted/i);
  });

  it("parses parallel OpenAI tool_calls and groups them by stepIndex on follow-up turns", async () => {
    const capturedBodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      capturedBodies.push(body);
      if (capturedBodies.length === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: { name: "filesystem.list_dir", arguments: '{"path":"."}' },
                    },
                    {
                      id: "call_2",
                      type: "function",
                      function: { name: "git.log", arguments: '{"limit":5}' },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: '{"content":"done","artifact":{"ok":true}}',
              },
            },
          ],
          usage: { prompt_tokens: 15, completion_tokens: 5 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const adapter = new OpenAICompatibleAgentModel(
      "https://127.0.0.1/v1",
      "test-model",
      "test-key",
      10,
    );
    const definition: AgentDefinition = {
      name: "explorer",
      role: "explorer",
      description: "test",
      toolGroups: ["filesystem", "git"],
      toolNames: ["filesystem.list_dir", "git.log"],
      modelRoute: "explorer",
      systemPrompt: "sys",
      maxParallel: 1,
      bestOfN: 1,
    };
    const tools: AgentToolDescriptor[] = [
      {
        name: "filesystem.list_dir",
        group: "filesystem",
        readOnly: true,
        description: "list",
        inputSchema: { type: "object" },
      },
      {
        name: "git.log",
        group: "git",
        readOnly: true,
        description: "log",
        inputSchema: { type: "object" },
      },
    ];

    const sessionId = randomUUID();
    const agentRunId = randomUUID();
    const first = await adapter.step(
      definition,
      {
        sessionId,
        agentRunId,
        objective: "inspect",
        systemPrompt: "sys",
        observations: [],
        artifacts: {},
        steering: [],
      },
      tools,
    );
    expect(first.step.type).toBe("tool");
    if (first.step.type === "tool") {
      expect(first.step.calls).toHaveLength(2);
    }

    await adapter.step(
      definition,
      {
        sessionId,
        agentRunId,
        objective: "inspect",
        systemPrompt: "sys",
        artifacts: {},
        observations: [
          {
            callId: "call_1",
            name: "filesystem.list_dir",
            arguments: { path: "." },
            output: { entries: [] },
            ok: true,
            stepIndex: 1,
          },
          {
            callId: "call_2",
            name: "git.log",
            arguments: { limit: 5 },
            output: [],
            ok: true,
            stepIndex: 1,
          },
        ],
        steering: ["focus on src/"],
      },
      tools,
    );

    const followUpMessages = capturedBodies[1]?.messages as Record<string, unknown>[];
    const assistantToolMessage = followUpMessages.find(
      (msg) => msg.role === "assistant" && Array.isArray(msg.tool_calls),
    );
    expect(assistantToolMessage?.tool_calls).toHaveLength(2);
    const toolMessages = followUpMessages.filter((msg) => msg.role === "tool");
    expect(toolMessages).toHaveLength(2);
    expect(
      followUpMessages.some(
        (msg) =>
          msg.role === "user" &&
          typeof msg.content === "string" &&
          msg.content.includes("focus on src/"),
      ),
    ).toBe(true);
  });

  it.each(["verified", "invalid", "unknown-tool", "bad-plan", "bad-envelope", "under-budget"])(
    "charges %s responses once, even before rejection or verification",
    async (kind) => {
      const fixture = await fixtureWorkspace();
      cleanups.push(fixture.cleanup);
      const roles: string[] = [];
      const fake = new FakeAgentModel();
      const adapter: AgentModel = {
        modelId: fake.modelId,
        async step(def, turn, tools) {
          roles.push(def.role);
          if (kind === "invalid")
            return {
              step: { type: "final", content: "missing patch", artifact: null },
              promptTokens: 100,
              cachedTokens: 40,
              completionTokens: 25,
            };
          return fake.step(def, turn, tools);
        },
      };
      // Leave room for the actual request estimate. The simulated provider
      // reports a larger prompt, exhausting the budget at response time.
      const reportedPrompt = kind.startsWith("bad-") || kind === "unknown-tool" ? 10000 : 100;
      const reply = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        Response.json({
          usage: {
            prompt_tokens: reportedPrompt,
            completion_tokens: 25,
            prompt_tokens_details: { cached_tokens: 40 },
          },
          choices:
            kind === "bad-envelope"
              ? []
              : [
                  {
                    message:
                      kind === "bad-plan"
                        ? { content: "{}" }
                        : {
                            content: null,
                            tool_calls: [
                              {
                                id: randomUUID(),
                                type: "function",
                                function: { name: "unknown_tool", arguments: "{}" },
                              },
                            ],
                          },
                  },
                ],
        }),
      );
      const services = createServices(
        {
          ...fixture.settings,
          modelProvider: "openai",
          maxTokensPerSession: kind === "under-budget" ? 236 : reportedPrompt,
          maxRepairRounds: 1,
        },
        kind === "bad-plan" ? undefined : new FakePlanningModel(),
        kind.startsWith("bad-") || kind === "unknown-tool" ? undefined : adapter,
      );
      const { engine, store, multiAgent } = services;
      cleanups.push(async () => store.close());
      const { id } = await engine.createSession("demo");
      if (kind === "bad-plan") {
        await expect(engine.generatePlan(id, "fix")).rejects.toThrow(/token budget/);
      } else {
        await engine.submitPlan(id, createPlan());
        await engine.resolveApproval(id, true, store.currentPlanSeq(id));
        const result = await multiAgent.executeReadyTasks(id, { profile: "fast" });
        expect(result.completedTaskIds.length).toBe(kind === "under-budget" ? 1 : 0);
      }
      const events = store.listEvents(id);
      const runs = store.listAgentRuns(id);
      const total = runs.reduce((n, r) => n + r.promptTokens + r.completionTokens, 0);
      const exceeded = events.filter((e) => e.eventType === "BUDGET_EXCEEDED");
      if (kind === "under-budget") {
        expect(roles).toEqual(["coder", "verifier"]);
        expect(total).toBe(235);
        expect(exceeded).toHaveLength(0);
      } else {
        expect(total).toBe(reportedPrompt + 25);
        expect(exceeded[0]?.payload).toMatchObject({ usedTokens: reportedPrompt + 25 });
        expect(runs.find((r) => r.promptTokens > 0)).toMatchObject({
          promptTokens: reportedPrompt,
          cachedTokens: 40,
          completionTokens: 25,
        });
        if (kind.startsWith("bad-") || kind === "unknown-tool")
          expect(reply).toHaveBeenCalledTimes(1);
        else expect(roles).toEqual(["coder"]);
        if (kind === "unknown-tool")
          expect(events.filter((e) => e.eventType === "MODEL_RESPONSE_REJECTED")).toHaveLength(1);
      }
    },
  );

  it("routes models per agent role and enforces maxTokensPerSession budget cap", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    const settings = {
      ...fixture.settings,
      modelRoutesJson: JSON.stringify({
        explorer: { model: "fast-explorer-mini" },
        coder: { model: "strong-coder-pro" },
      }),
      maxTokensPerSession: 50,
    };
    const services = createServices(settings, new FakePlanningModel(), new FakeAgentModel());
    cleanups.push(async () => services.store.close());

    const routed = new RoutedAgentModel(
      new FakeAgentModel(),
      settings.modelRoutesJson,
      settings,
      services.llamaContext,
    );
    expect(routed.modelForRoute("explorer").modelId).toBe("fast-explorer-mini");
    expect(routed.modelForRoute("coder").modelId).toBe("strong-coder-pro");
    expect(routed.modelForRoute("verifier").modelId).toBe("test-agent-model");

    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Update greeting within tiny token cap");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );

    const result = await services.multiAgent.executeReadyTasks(session.id);
    expect(result.completedTaskIds).toEqual([]);
    expect(result.blockedTaskIds).toHaveLength(1);
    const events = services.store.listEvents(session.id, 0, 200);
    expect(events.some((event) => event.eventType === "BUDGET_EXCEEDED")).toBe(true);
  });

  it("supports paginated read_file, list_dir, checkpointed move, AST-scoped fuzzy patch, and test summary parsing", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);
    const services = createServices(
      fixture.settings,
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    cleanups.push(async () => services.store.close());

    const session = await services.engine.createSession("demo");
    await fs.mkdir(path.join(session.worktreePath, "src"), { recursive: true });
    const sampleTs = [
      "export function alpha(): number {",
      "  const value = 1;",
      "  return value;",
      "}",
      "",
      "export function beta(): number {",
      "  const value = 1;",
      "  return value;",
      "}",
      "",
    ].join("\n");
    await fs.writeFile(path.join(session.worktreePath, "src", "math.ts"), sampleTs, "utf8");

    const scope: ToolScope = {
      sessionId: session.id,
      agentRunId: services.store.getOrchestratorRunId(session.id),
      role: "coder",
      groups: ["filesystem"],
    };

    const plain = await callTool(services.pluginBus, scope, "filesystem", "filesystem.read_file", {
      path: "src/math.ts",
    });
    expect(typeof plain).toBe("string");

    const paged = (await callTool(services.pluginBus, scope, "filesystem", "filesystem.read_file", {
      path: "src/math.ts",
      startLine: 6,
      endLine: 9,
    })) as { content: string; totalLines: number; truncated: boolean };
    expect(paged.content).toContain("6 | export function beta()");
    expect(paged.totalLines).toBeGreaterThanOrEqual(9);

    const listing = (await callTool(
      services.pluginBus,
      scope,
      "filesystem",
      "filesystem.list_dir",
      { path: ".", maxDepth: 2 },
    )) as { entries: string[]; total: number; truncated: boolean };
    expect(listing.entries).toContain("src/math.ts");

    // Move is blocked in PLAN mode
    await expect(
      callTool(services.pluginBus, scope, "filesystem", "filesystem.move", {
        from: "hello.txt",
        to: "src/hello.txt",
      }),
    ).rejects.toThrow();

    // AST-scoped fuzzy patch replaces only inside `beta` with whitespace-trimmed fallback
    const prepared = await prepareFuzzyPatch(session.worktreePath, {
      filePath: "src/math.ts",
      action: "update",
      targetSymbol: "beta",
      patch: [
        "<<<<<<< SEARCH",
        "const value = 1;",
        "=======",
        "const value = 42;",
        ">>>>>>> REPLACE",
      ].join("\n"),
    });
    expect(prepared.newContent).toContain("export function alpha(): number {\n  const value = 1;");
    expect(prepared.newContent).toContain("export function beta(): number {\n  const value = 42;");

    // Approve session and test ACT-mode filesystem.move with Shadow Git checkpoints
    await services.engine.generatePlan(session.id, "Move hello.txt");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const moved = (await callTool(services.pluginBus, scope, "filesystem", "filesystem.move", {
      from: "hello.txt",
      to: "src/hello-moved.txt",
    })) as { from: string; to: string; beforeCheckpointSha: string; afterCheckpointSha: string };
    expect(moved.to).toBe("src/hello-moved.txt");
    expect(moved.beforeCheckpointSha.length).toBeGreaterThan(6);
    expect(moved.afterCheckpointSha.length).toBeGreaterThan(6);
    expect(
      await fs.readFile(path.join(session.worktreePath, "src", "hello-moved.txt"), "utf8"),
    ).toBe("hello\n");

    // Multi-framework test summary parser
    expect(
      parseTestSummary("Tests  1 failed | 12 passed | 2 skipped\n× foo fails", ""),
    ).toMatchObject({
      framework: "vitest",
      passed: 12,
      failed: 1,
      skipped: 2,
    });
    expect(parseTestSummary("=== 1 failed, 5 passed, 1 skipped in 0.42s ===", "")).toMatchObject({
      framework: "pytest",
      passed: 5,
      failed: 1,
      skipped: 1,
    });
    expect(
      parseTestSummary("--- PASS: TestOne (0.00s)\n--- FAIL: TestTwo (0.01s)\nFAIL", ""),
    ).toMatchObject({
      framework: "go-test",
      passed: 1,
      failed: 1,
    });
    expect(
      parseTestSummary("test result: FAILED. 3 passed; 1 failed; 2 ignored; 0 measured;", ""),
    ).toMatchObject({
      framework: "cargo-test",
      passed: 3,
      failed: 1,
      skipped: 2,
    });
  });

  it("provides scrapyard-git-workflow plugin tools, safe branch landing, and worktree cleanup", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);
    const app = createApp(fixture.settings, new FakePlanningModel(), new FakeAgentModel());
    cleanups.push(async () => app.close());

    const services = app.services;
    expect(services.agentPlugins.get("scrapyard-git-workflow")).toBeDefined();
    expect(services.agentPlugins.get("scrapyard-github")).toBeDefined();
    expect(services.agentPlugins.diagnostics().filter((d) => d.severity === "error")).toEqual([]);

    const session = await services.engine.createSession("demo");
    const scope: ToolScope = {
      sessionId: session.id,
      agentRunId: services.store.getOrchestratorRunId(session.id),
      role: "coder",
      groups: ["git"],
    };

    const logEntries = (await callTool(services.pluginBus, scope, "git", "git.log", {
      limit: 5,
    })) as { sha: string; subject: string }[];
    expect(logEntries[0]?.subject).toBe("initial");

    const shown = (await callTool(services.pluginBus, scope, "git", "git.show", {
      ref: logEntries[0]?.sha ?? "HEAD",
    })) as { output: string };
    expect(shown.output).toContain("hello.txt");

    const blamed = (await callTool(services.pluginBus, scope, "git", "git.blame", {
      filePath: "hello.txt",
      startLine: 1,
      endLine: 5,
    })) as { lines: string };
    expect(blamed.lines).toContain("hello");

    await services.engine.generatePlan(session.id, "Update greeting");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    await fs.writeFile(path.join(session.worktreePath, "hello.txt"), "hello\nworld\n", "utf8");

    const committed = (await callTool(services.pluginBus, scope, "git", "git.commit", {
      message: "feat: update greeting",
    })) as { commitSha: string };
    expect(committed.commitSha.length).toBeGreaterThan(6);

    const branchDiff = (await callTool(services.pluginBus, scope, "git", "git.branch_diff", {
      baseRef: "main",
      statOnly: true,
    })) as { diff: string };
    expect(branchDiff.diff).toContain("hello.txt");

    // Refuses landing onto main
    const blockedLand = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/git/land`,
      payload: { branchName: "main" },
    });
    expect(blockedLand.statusCode).toBe(403);

    // Lands onto a safe feature branch
    const landed = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/git/land`,
      payload: { branchName: "feat/demo-land" },
    });
    expect(landed.statusCode).toBe(200);
    expect(landed.json()).toMatchObject({ branchName: "feat/demo-land", filesChanged: 1 });

    // Cleanup blocked while session is still running, succeeds after completion
    const prematureCleanup = await app.inject({
      method: "DELETE",
      url: `/v1/sessions/${session.id}/worktree`,
    });
    expect(prematureCleanup.statusCode).toBe(409);

    await services.engine.completeSession(session.id);
    const cleaned = await app.inject({
      method: "DELETE",
      url: `/v1/sessions/${session.id}/worktree`,
    });
    expect(cleaned.statusCode).toBe(200);
    expect(cleaned.json()).toMatchObject({ removed: true });
  });

  it("gates scrapyard-github behind opt-in flag and explicit PR_PUSH_APPROVED approval", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);
    const services = createServices(
      fixture.settings,
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    cleanups.push(async () => services.store.close());

    const session = await services.engine.createSession("demo");
    const scope: ToolScope = {
      sessionId: session.id,
      agentRunId: services.store.getOrchestratorRunId(session.id),
      role: "coder",
      groups: ["git"],
    };

    // Disabled by default
    await expect(
      callTool(services.pluginBus, scope, "git", "github.issue_read", { repo: "o/r", number: 1 }),
    ).rejects.toThrow(/disabled/i);

    // Enabled service with mocked gh runner
    const calls: string[][] = [];
    const runner: GhCommandRunner = async (_cwd, argv) => {
      calls.push(argv);
      if (argv[0] === "gh" && argv[1] === "issue") {
        return {
          argv,
          exitCode: 0,
          stdout: JSON.stringify({ number: 7, title: "Fix bug", state: "OPEN" }),
          stderr: "",
          timedOut: false,
        };
      }
      if (argv[0] === "gh" && argv[1] === "pr" && argv[2] === "view") {
        return {
          argv,
          exitCode: 0,
          stdout: JSON.stringify({ number: 9, state: "OPEN", statusCheckRollup: [] }),
          stderr: "",
          timedOut: false,
        };
      }
      if (argv[0] === "gh" && argv[1] === "pr" && argv[2] === "create") {
        return {
          argv,
          exitCode: 0,
          stdout: "https://github.com/o/r/pull/42\n",
          stderr: "",
          timedOut: false,
        };
      }
      return {
        argv,
        exitCode: 0,
        stdout: "pushed",
        stderr: "",
        timedOut: false,
      };
    };

    const gitWorkflow = services.gitWorkflow;
    if (!gitWorkflow) {
      throw new Error("expected gitWorkflow service to be registered");
    }
    const gh = new GithubCollaborationService(
      services.store,
      services.backend,
      gitWorkflow,
      true,
      runner,
    );

    const issue = (await gh.readIssue(scope, { repo: "o/r", number: 7 })) as { title: string };
    expect(issue.title).toBe("Fix bug");

    const checks = (await gh.prChecks(scope, { repo: "o/r", number: 9 })) as { number: number };
    expect(checks.number).toBe(9);

    await services.engine.generatePlan(session.id, "Prepare PR");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    await fs.writeFile(path.join(session.worktreePath, "hello.txt"), "hello\npr\n", "utf8");

    // Blocked before PR_PUSH_APPROVED
    await expect(
      gh.createPullRequest(scope, {
        repo: "o/r",
        title: "feat: demo PR",
        body: "Automated PR body",
        base: "main",
        head: "feat/demo-pr",
        draft: true,
      }),
    ).rejects.toThrow(/push approval/i);

    gh.approvePush(session.id, true, "feat/demo-pr");
    const pr = await gh.createPullRequest(scope, {
      repo: "o/r",
      title: "feat: demo PR",
      body: "Automated PR body",
      base: "main",
      head: "feat/demo-pr",
      draft: true,
    });
    expect(pr.url).toBe("https://github.com/o/r/pull/42");
    expect(calls.some((argv) => argv[0] === "git" && argv[1] === "push")).toBe(true);
    expect(calls.some((argv) => argv[0] === "gh" && argv[1] === "pr" && argv[2] === "create")).toBe(
      true,
    );

    const events = services.store.listEvents(session.id, 0, 200);
    expect(events.some((event) => event.eventType === "PR_PUSH_APPROVED")).toBe(true);
    expect(events.some((event) => event.eventType === "PR_CREATED")).toBe(true);
  });

  it("delivers EventStore PubSub notifications immediately on commit", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);
    const services = createServices(
      fixture.settings,
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    cleanups.push(async () => services.store.close());

    const session = await services.engine.createSession("demo");
    const received: string[] = [];
    const unsubscribe = services.store.subscribe(session.id, (event) => {
      received.push(event.eventType);
    });

    await services.engine.steer(session.id, "switch to compact output", "OPEN_WEBUI");
    unsubscribe();
    await services.engine.steer(session.id, "ignored after unsubscribe", "OPEN_WEBUI");

    expect(received).toContain("USER_STEERED");
    expect(received.filter((type) => type === "USER_STEERED")).toHaveLength(1);
  });
});
