import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import { ToolRouter } from "../src/agents/tool-router.js";
import { createApp } from "../src/http/app.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import type { AgentModel, AgentStepGeneration, AgentToolDescriptor } from "../src/model/types.js";
import { ToolPolicy } from "../src/policy.js";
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

describe("v0.5 adaptive reflex harness, KV-cache purity, self-repair, and atomic fork", () => {
  it("routes a minimal <=8 coder toolset before step 1 and activates bundles only on intent", async () => {
    const definitions = new AgentDefinitionRegistry();
    const coder = definitions.forRole("coder");
    const router = new ToolRouter();

    const routine = await router.route({
      definition: coder,
      objective: "Fix null check in user parser",
      taskTitle: "Add guard for empty payload",
      githubEnabled: true,
      hasMcpServers: true,
    });
    expect(routine.toolNames.length).toBeLessThanOrEqual(8);
    expect(routine.activatedBundles).toEqual([]);
    expect(routine.toolNames).toContain("apply_patch");
    expect(routine.toolNames).not.toContain("github.pr_create");
    expect(routine.toolNames).not.toContain("git.commit");

    const refactorAndGit = await router.route({
      definition: coder,
      objective: "Refactor auth module and inspect git blame history",
      taskTitle: "Rename helper and check regression commit",
      githubEnabled: false,
      hasMcpServers: false,
    });
    expect(refactorAndGit.activatedBundles).toContain("refactor");
    expect(refactorAndGit.activatedBundles).toContain("git-forensics");
    expect(refactorAndGit.toolNames).toContain("ast_rewrite");
    expect(refactorAndGit.toolNames).toContain("git.log");
    expect(refactorAndGit.toolNames).not.toContain("git.commit");
    expect(refactorAndGit.toolNames).not.toContain("github.pr_create");

    const withReflex = new ToolRouter({
      async classify() {
        return { activatedBundles: ["github"], recommendedProfile: "thorough" };
      },
    });
    const refined = await withReflex.route({
      definition: coder,
      objective: "Simple edit",
      taskTitle: "Simple edit",
      githubEnabled: true,
      hasMcpServers: false,
    });
    expect(refined.recommendedProfile).toBe("thorough");
    expect(refined.toolNames).toContain("github.issue_read");
    expect(refined.toolNames).not.toContain("github.pr_create");
  });

  it("keeps prior observation messages byte-identical across steps (KV-cache pure) and supports SSE streaming", async () => {
    const capturedPayloads: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      capturedPayloads.push(payload);
      if (payload.stream === true) {
        const sse = [
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_stream", type: "function", function: { name: "filesystem__read_file", arguments: '{"pa' } }] } }] })}`,
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.txt"}' } }] } }] })}`,
          `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 42, completion_tokens: 11 } })}`,
          "data: [DONE]",
          "",
        ].join("\n\n");
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response(
        JSON.stringify({
          choices: [
            { message: { role: "assistant", content: '{"content":"done","artifact":null}' } },
          ],
          usage: { prompt_tokens: 20, completion_tokens: 5 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const definition = new AgentDefinitionRegistry().forRole("coder");
    const tools: AgentToolDescriptor[] = [
      {
        name: "filesystem.read_file",
        group: "filesystem",
        readOnly: true,
        description: "read",
        inputSchema: { type: "object" },
      },
    ];
    const largeOutput = `${"HEAD_MARKER_".repeat(450)}MIDDLE_FILLER${"TAIL_MARKER_".repeat(450)}`;
    const makeObs = (index: number) => ({
      callId: `00000000-0000-4000-8000-00000000000${index}`,
      name: "filesystem.read_file",
      arguments: { path: `f${index}.txt` },
      output: index === 0 ? largeOutput : `small-${index}`,
      ok: true,
      stepIndex: index + 1,
    });

    const adapter = new OpenAICompatibleAgentModel(
      "https://127.0.0.1/v1",
      "test-model",
      "test-key",
      10,
    );
    const baseTurn = {
      sessionId: randomUUID(),
      agentRunId: randomUUID(),
      objective: "test",
      systemPrompt: "sys",
      artifacts: {},
    };

    const obs7 = Array.from({ length: 7 }, (_, idx) => makeObs(idx));
    await adapter.step(definition, { ...baseTurn, observations: obs7 }, tools);
    const obs8 = [...obs7, makeObs(7)];
    await adapter.step(definition, { ...baseTurn, observations: obs8 }, tools);

    const messages7 = capturedPayloads[0]?.messages as Record<string, unknown>[];
    const messages8 = capturedPayloads[1]?.messages as Record<string, unknown>[];
    // Every single prefix message from step 7 must remain byte-for-byte identical on step 8!
    for (let i = 0; i < messages7.length; i += 1) {
      expect(messages8[i]).toEqual(messages7[i]);
    }
    expect(String(messages7[0]?.content)).toContain("TOON");
    expect(decode(String(messages7[1]?.content))).toEqual({
      agent: "coder",
      role: "coder",
      objective: "test",
      artifacts: {},
    });
    // Head + tail preservation on oversized observation #0
    const firstToolMsg = String(messages7[3]?.content ?? "");
    expect(firstToolMsg.length).toBeLessThanOrEqual(8000);
    expect(decode(firstToolMsg)).toMatchObject({ ok: true, truncated: true });
    expect(decode(String(messages7[5]?.content))).toEqual({ ok: true, output: "small-1" });
    expect(messages7[4]).toMatchObject({
      role: "assistant",
      tool_calls: [{ function: { name: "filesystem__read_file", arguments: '{"path":"f1.txt"}' } }],
    });
    expect(firstToolMsg).toContain("HEAD_MARKER_");
    expect(firstToolMsg).toContain("TAIL_MARKER_");

    // SSE streaming mode
    const streamingAdapter = new OpenAICompatibleAgentModel(
      "https://127.0.0.1/v1",
      "test-model",
      "test-key",
      10,
      undefined,
      true,
    );
    const streamed = await streamingAdapter.step(
      definition,
      { ...baseTurn, observations: [] },
      tools,
    );
    expect(streamed.step.type).toBe("tool");
    if (streamed.step.type === "tool") {
      expect(streamed.step.call.name).toBe("filesystem.read_file");
      expect(streamed.step.call.arguments).toEqual({ path: "a.txt" });
    }
    expect(streamed.promptTokens).toBe(42);
    expect(streamed.completionTokens).toBe(11);
  });

  it("runs single-worktree Tier 1 + Tier 2 closed-loop self-repair without spawning extra worktrees", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    let coderCalls = 0;
    const seenRepairBriefs: unknown[] = [];
    const seenToolCounts: number[] = [];

    const repairModel: AgentModel = {
      modelId: "self-repair-model",
      async step(definition, turn, tools): Promise<AgentStepGeneration> {
        if (definition.role === "coder") {
          coderCalls += 1;
          seenToolCounts.push(tools.length);
          if (turn.artifacts.repairBrief) {
            seenRepairBriefs.push(turn.artifacts.repairBrief);
          }
          const line = coderCalls === 1 ? "+draft-missing-footer" : "+scrapyard-fixed";
          const patch = [
            "diff --git a/hello.txt b/hello.txt",
            "--- a/hello.txt",
            "+++ b/hello.txt",
            "@@ -1 +1,2 @@",
            " hello",
            line,
            "",
          ].join("\n");
          return {
            step: { type: "final", content: patch, artifact: { patch } },
            promptTokens: 30,
            cachedTokens: 10,
            completionTokens: 15,
          };
        }
        if (definition.role === "verifier") {
          const approved = coderCalls >= 2;
          return {
            step: {
              type: "final",
              content: approved ? "ok" : "missing scrapyard-fixed line",
              artifact: {
                approved,
                reason: approved ? "verified" : "missing required scrapyard-fixed footer",
              },
            },
            promptTokens: 20,
            cachedTokens: 5,
            completionTokens: 10,
          };
        }
        return {
          step: { type: "final", content: "explored", artifact: { summary: "ok" } },
          promptTokens: 10,
          cachedTokens: 0,
          completionTokens: 5,
        };
      },
    };

    const services = createServices(fixture.settings, new FakePlanningModel(), repairModel);
    cleanups.push(async () => services.store.close());

    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Update greeting");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );

    const result = await services.multiAgent.executeReadyTasks(session.id);
    expect(result.completedTaskIds).toHaveLength(1);
    expect(result.profile).toBe("adaptive");
    expect(result.repairRounds).toBe(1);
    expect(result.escalations).toBe(0);
    expect(seenRepairBriefs).toHaveLength(1);
    expect(JSON.stringify(seenRepairBriefs[0])).toContain(
      "missing required scrapyard-fixed footer",
    );
    expect(seenToolCounts.every((count) => count <= 8)).toBe(true);
    expect(await fs.readFile(path.join(session.worktreePath, "hello.txt"), "utf8")).toBe(
      "hello\nscrapyard-fixed\n",
    );
    const events = services.store.listEvents(session.id, 0, 200);
    expect(events.some((event) => event.eventType === "REPAIR_ATTEMPTED")).toBe(true);
    expect(events.some((event) => event.eventType === "CONTEXT_PROJECTED")).toBe(true);
    expect(events.some((event) => event.eventType === "ESCALATED")).toBe(false);
    // Zero explorer subagents were needed!
    expect(
      events.filter(
        (event) => event.eventType === "SUBAGENT_DISPATCHED" && event.payload.role === "explorer",
      ),
    ).toHaveLength(0);
  });

  it("escalates automatically to Tier 3 multi-worktree Best-of-N after Tier 1+2 fail", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    let coderAttempts = 0;
    const escalatingModel: AgentModel = {
      modelId: "escalating-model",
      async step(definition): Promise<AgentStepGeneration> {
        if (definition.role === "explorer") {
          return {
            step: { type: "final", content: "found root cause", artifact: { summary: "ok" } },
            promptTokens: 10,
            cachedTokens: 0,
            completionTokens: 5,
          };
        }
        if (definition.role === "coder") {
          coderAttempts += 1;
          const patch = [
            "diff --git a/hello.txt b/hello.txt",
            "--- a/hello.txt",
            "+++ b/hello.txt",
            "@@ -1 +1,2 @@",
            " hello",
            coderAttempts <= 2 ? "+bad-attempt" : "+escalated-success",
            "",
          ].join("\n");
          return {
            step: { type: "final", content: patch, artifact: { patch } },
            promptTokens: 20,
            cachedTokens: 0,
            completionTokens: 10,
          };
        }
        const approved = coderAttempts > 2;
        return {
          step: {
            type: "final",
            content: approved ? "approved" : "rejected",
            artifact: { approved, reason: approved ? "good" : "still wrong" },
          },
          promptTokens: 10,
          cachedTokens: 0,
          completionTokens: 5,
        };
      },
    };

    const services = createServices(
      { ...fixture.settings, maxRepairRounds: 1, executionProfile: "adaptive" },
      new FakePlanningModel(),
      escalatingModel,
    );
    cleanups.push(async () => services.store.close());

    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Update greeting");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );

    const result = await services.multiAgent.executeReadyTasks(session.id);
    expect(result.completedTaskIds).toHaveLength(1);
    expect(result.escalations).toBe(1);
    expect(result.repairRounds).toBe(1);
    expect(await fs.readFile(path.join(session.worktreePath, "hello.txt"), "utf8")).toBe(
      "hello\nescalated-success\n",
    );
    const events = services.store.listEvents(session.id, 0, 300);
    expect(events.some((event) => event.eventType === "ESCALATED")).toBe(true);
  });

  it("broadcasts steering to ALL parallel candidates without stealing and supports mid-flight cancel", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    const candidateSteerings: string[][] = [];
    const broadcastModel: AgentModel = {
      modelId: "broadcast-model",
      async step(definition, turn): Promise<AgentStepGeneration> {
        if (definition.role === "coder") {
          candidateSteerings.push([...(turn.steering ?? [])]);
          const patch = [
            "diff --git a/hello.txt b/hello.txt",
            "--- a/hello.txt",
            "+++ b/hello.txt",
            "@@ -1 +1,2 @@",
            " hello",
            "+steered",
            "",
          ].join("\n");
          return {
            step: { type: "final", content: patch, artifact: { patch } },
            promptTokens: 10,
            cachedTokens: 0,
            completionTokens: 5,
          };
        }
        if (definition.role === "verifier") {
          return {
            step: { type: "final", content: "ok", artifact: { approved: true, reason: "ok" } },
            promptTokens: 5,
            cachedTokens: 0,
            completionTokens: 5,
          };
        }
        return {
          step: { type: "final", content: "ok", artifact: { summary: "ok" } },
          promptTokens: 5,
          cachedTokens: 0,
          completionTokens: 5,
        };
      },
    };

    const services = createServices(
      { ...fixture.settings, executionProfile: "thorough" },
      new FakePlanningModel(),
      broadcastModel,
    );
    cleanups.push(async () => services.store.close());

    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Update greeting");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    await services.engine.steer(session.id, "ALWAYS_USE_STRICT_TYPES", "OPEN_WEBUI");

    const result = await services.multiAgent.executeReadyTasks(session.id);
    expect(result.completedTaskIds).toHaveLength(1);
    expect(candidateSteerings).toHaveLength(2);
    expect(candidateSteerings.every((list) => list.includes("ALWAYS_USE_STRICT_TYPES"))).toBe(true);

    // Mid-flight cancel test
    const slowModel: AgentModel = {
      modelId: "slow-model",
      async step(_def, _turn, _tools, signal): Promise<AgentStepGeneration> {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 5_000);
          signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          });
        });
        return {
          step: { type: "final", content: "never", artifact: null },
          promptTokens: 1,
          cachedTokens: 0,
          completionTokens: 1,
        };
      },
    };
    const app = createApp(
      { ...fixture.settings, databasePath: path.join(fixture.root, "cancel.sqlite3") },
      new FakePlanningModel(),
      slowModel,
    );
    cleanups.push(async () => app.close());

    const cancelSession = await app.services.engine.createSession("demo");
    await app.services.engine.generatePlan(cancelSession.id, "Long job");
    await app.services.engine.resolveApproval(
      cancelSession.id,
      true,
      app.services.engine.store.currentPlanSeq(cancelSession.id),
    );

    const running = app.services.multiAgent.executeReadyTasks(cancelSession.id);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const cancelResponse = await app.inject({
      method: "POST",
      url: `/v1/sessions/${cancelSession.id}/cancel`,
    });
    expect(cancelResponse.statusCode).toBe(200);
    expect(cancelResponse.json()).toMatchObject({ cancelled: true });
    const cancelledResult = await running;
    expect(cancelledResult.blockedTaskIds).toHaveLength(1);
    const cancelEvents = app.services.store.listEvents(cancelSession.id, 0, 100);
    expect(cancelEvents.some((event) => event.eventType === "SESSION_CANCELLED")).toBe(true);
  });

  it("atomically forks session state + Shadow Git worktree and evaluates granular ToolPolicy rules", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);
    const app = createApp(fixture.settings, new FakePlanningModel(), new FakeAgentModel());
    cleanups.push(async () => app.close());

    const parent = await app.services.engine.createSession("demo");
    await app.services.engine.generatePlan(parent.id, "Diverging experiment");
    await app.services.engine.resolveApproval(
      parent.id,
      true,
      app.services.engine.store.currentPlanSeq(parent.id),
    );
    await fs.writeFile(path.join(parent.worktreePath, "hello.txt"), "hello\nparent-v1\n", "utf8");

    const forkRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${parent.id}/fork`,
      payload: {},
    });
    expect(forkRes.statusCode).toBe(201);
    const child = forkRes.json() as { id: string; worktreePath: string; workflowMode: string };
    expect(child.id).not.toBe(parent.id);
    expect(child.workflowMode).toBe("PLAN");
    expect(app.services.store.getSession(child.id).status).toBe("WAITING_APPROVAL");
    expect(await fs.readFile(path.join(child.worktreePath, "hello.txt"), "utf8")).toBe(
      "hello\nparent-v1\n",
    );

    // Mutate child without affecting parent
    await fs.writeFile(path.join(child.worktreePath, "hello.txt"), "hello\nchild-v2\n", "utf8");
    expect(await fs.readFile(path.join(parent.worktreePath, "hello.txt"), "utf8")).toBe(
      "hello\nparent-v1\n",
    );

    const parentEvents = app.services.store.listEvents(parent.id, 0, 100);
    expect(parentEvents.some((event) => event.eventType === "SESSION_FORKED")).toBe(true);

    // Granular allow/ask/deny ToolPolicy rules
    const policy = new ToolPolicy([
      { tool: "terminal.exec", pattern: "rm -rf *", action: "deny", reason: "destructive command" },
    ]);
    expect(policy.evaluatePermission("filesystem.read_file", "src/app.ts").action).toBe("allow");
    expect(policy.evaluatePermission("filesystem.read_file", "config/.env.local").action).toBe(
      "deny",
    );
    expect(policy.evaluatePermission("github.pr_create").action).toBe("ask");
    expect(policy.evaluatePermission("terminal.exec", "rm -rf /tmp/foo").action).toBe("deny");
    expect(policy.evaluatePermission("terminal.exec", "npm test").action).toBe("allow");
  });
});
