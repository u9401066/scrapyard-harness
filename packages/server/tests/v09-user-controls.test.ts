import "./synthetic-directory.js";
import type { AgentDefinition, QueuedPrompt, SessionControlState } from "@scrapyard/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import type { AgentModel, AgentStepGeneration } from "../src/model/types.js";
import { createServices } from "../src/services.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace, helloPatch } from "./helpers.js";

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

describe("v0.9 complete user control plane (steer, queue, pause, continue, stop, retry, answer-now, thinking level, more thinking, ultracode, compact)", () => {
  it("supports cooperative pause/continue, follow-up prompt queue draining, thinking levels, more thinking, and ultracode", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    let stepCalls = 0;
    let releasePauseCheck: (() => void) | null = null;
    const pauseCheckReady = new Promise<void>((resolve) => {
      releasePauseCheck = resolve;
    });

    const controlledModel: AgentModel = {
      modelId: "controlled-mock",
      step: async (definition, turn): Promise<AgentStepGeneration> => {
        stepCalls += 1;
        if (definition.role === "explorer") {
          return {
            step: { type: "final", content: "Explored", artifact: { files: ["src/hello.ts"] } },
            promptTokens: 30,
            cachedTokens: 10,
            completionTokens: 10,
          };
        }
        if (definition.role === "verifier") {
          return {
            step: {
              type: "final",
              content: "Approved",
              artifact: { approved: true, reason: "ok" },
            },
            promptTokens: 30,
            cachedTokens: 10,
            completionTokens: 10,
          };
        }
        if (stepCalls === 1) {
          releasePauseCheck?.();
        }
        return {
          step: {
            type: "final",
            content: "Applied update",
            artifact: { patch: helloPatch(), thinkingLevel: turn.artifacts.thinkingLevel },
          },
          promptTokens: 40,
          cachedTokens: 15,
          completionTokens: 20,
        };
      },
    };

    const app = createApp(fixture.settings, new FakePlanningModel(), controlledModel);
    cleanups.push(async () => app.close());

    const session = (
      await app.inject({ method: "POST", url: "/v1/sessions", payload: { repoId: "demo" } })
    ).json() as { id: string };

    // 1. Thinking level + More Thinking + UltraCode controls via REST
    const thinkRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/thinking`,
      payload: { level: "low" },
    });
    expect(thinkRes.statusCode).toBe(200);
    expect((thinkRes.json() as SessionControlState).thinkingLevel).toBe("low");

    const moreRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/thinking/more`,
      payload: { note: "Check null edge cases" },
    });
    expect(moreRes.statusCode).toBe(200);
    const afterMore = moreRes.json() as SessionControlState;
    expect(afterMore.thinkingLevel).toBe("medium");
    expect(afterMore.thinkingBudgetBoostChars).toBe(8_000);

    const ultraRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/ultracode`,
      payload: { enabled: true },
    });
    expect(ultraRes.statusCode).toBe(200);
    const ultraPayload = ultraRes.json() as { controls: SessionControlState };
    expect(ultraPayload.controls.ultracode).toBe(true);
    expect(ultraPayload.controls.thinkingLevel).toBe("max");

    // Disable ultracode so single-task pause/queue flow runs predictably
    await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/ultracode`,
      payload: { enabled: false },
    });

    // 2. Plan, approve, pause BEFORE starting ACT, then verify pause blocks cleanly until /continue!
    await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/plan`,
      payload: { objective: "Update greeting" },
    });
    await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/approval`,
      payload: { approved: true, planSeq: app.services.store.currentPlanSeq(session.id) },
    });

    // Queue a non-interrupting follow-up prompt
    const queueRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/queue`,
      payload: { content: "Follow-up: double check greeting export", sourceClient: "VSCODE" },
    });
    expect(queueRes.statusCode).toBe(201);
    const queuedList = (
      await app.inject({ method: "GET", url: `/v1/sessions/${session.id}/queue` })
    ).json() as QueuedPrompt[];
    expect(queuedList).toHaveLength(1);

    const pauseRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/pause`,
      payload: { reason: "reviewing diff" },
    });
    expect((pauseRes.json() as SessionControlState).paused).toBe(true);

    // Start ACT while paused -> must wait without calling model until /continue!
    const actPromise = app.services.multiAgent.executeReadyTasks(session.id);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(stepCalls).toBe(0);

    // Resume via POST /continue -> unblocks active execution and drains the queued follow-up task too!
    const continueRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/continue`,
      payload: {},
    });
    expect(continueRes.statusCode).toBe(200);
    expect((continueRes.json() as { resumedFromPause: boolean }).resumedFromPause).toBe(true);

    await pauseCheckReady;
    const actOutcome = await actPromise;
    // Original planned task + auto-drained queued follow-up task both ran!
    expect(
      actOutcome.completedTaskIds.length + actOutcome.blockedTaskIds.length,
    ).toBeGreaterThanOrEqual(2);
    expect(app.services.controls.listQueue(session.id, true)).toHaveLength(0);

    // 3. Manual /compact projects working state
    const compactRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/compact`,
    });
    expect(compactRes.statusCode).toBe(200);
    expect(
      app.services.store
        .listEvents(session.id)
        .some((e) => e.eventType === "CONTEXT_COMPACT_REQUESTED" && e.payload.mode === "manual"),
    ).toBe(true);
  });

  it("retries blocked tasks cleanly via POST /retry and supports Answer Now mid-stream interruption", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    let coderAttempts = 0;
    const flakyModel: AgentModel = {
      modelId: "flaky-mock",
      step: async (definition): Promise<AgentStepGeneration> => {
        if (definition.role === "verifier") {
          return {
            step: {
              type: "final",
              content: "Approved",
              artifact: { approved: true, reason: "ok" },
            },
            promptTokens: 20,
            cachedTokens: 5,
            completionTokens: 10,
          };
        }
        if (definition.role === "explorer") {
          return {
            step: { type: "final", content: "Explored", artifact: { files: ["src/hello.ts"] } },
            promptTokens: 20,
            cachedTokens: 5,
            completionTokens: 10,
          };
        }
        coderAttempts += 1;
        if (coderAttempts <= 4) {
          throw new Error("simulated transient coder failure");
        }
        return {
          step: {
            type: "final",
            content: "Succeeded on retry",
            artifact: { patch: helloPatch() },
          },
          promptTokens: 30,
          cachedTokens: 10,
          completionTokens: 15,
        };
      },
    };

    const app = createApp(
      { ...fixture.settings, executionProfile: "fast", maxRepairRounds: 0 },
      new FakePlanningModel(),
      flakyModel,
    );
    cleanups.push(async () => app.close());

    const session = (
      await app.inject({ method: "POST", url: "/v1/sessions", payload: { repoId: "demo" } })
    ).json() as { id: string };
    await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/plan`,
      payload: { objective: "Update greeting" },
    });
    await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/approval`,
      payload: { approved: true, planSeq: app.services.store.currentPlanSeq(session.id) },
    });

    // First run fails and marks task BLOCKED
    const firstAct = await app.services.multiAgent.executeReadyTasks(session.id, {
      profile: "fast",
    });
    expect(firstAct.blockedTaskIds).toHaveLength(1);
    expect(app.services.store.listTasks(session.id)[0]?.status).toBe("BLOCKED");

    // Bump coderAttempts past failure threshold and call POST /retry with bumpThinking: true!
    coderAttempts = 5;
    const retryRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/retry`,
      payload: { bumpThinking: true, execute: true },
    });
    expect(retryRes.statusCode).toBe(200);
    const retryData = retryRes.json() as {
      retriedTaskIds: string[];
      execution: { completedTaskIds: string[] };
    };
    expect(retryData.retriedTaskIds).toHaveLength(1);
    expect(retryData.execution.completedTaskIds).toHaveLength(1);
    expect(app.services.controls.getState(session.id).thinkingLevel).toBe("high");

    // Now test `Answer Now` (立刻回答) interrupting a slow in-flight model call & forcing immediate tools=[] answer!
    const services = createServices(
      fixture.settings,
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    cleanups.push(async () => services.store.close());
    const liveSession = await services.engine.createSession("demo");
    const runId = services.store.getOrchestratorRunId(liveSession.id);

    const requestBodies: { tools?: unknown[]; max_tokens?: number; reasoning_effort?: string }[] =
      [];
    let fetchCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      fetchCount += 1;
      requestBodies.push(
        JSON.parse(String(init?.body ?? "{}")) as {
          tools?: unknown[];
          reasoning_effort?: string;
        },
      );
      if (fetchCount === 1) {
        // Simulate a long-running thinking request aborted by user clicking Answer Now!
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Immediate synthesized answer!" } }],
          usage: { prompt_tokens: 20, completion_tokens: 8 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const openAiModel = new OpenAICompatibleAgentModel(
      "http://127.0.0.1:8081/v1",
      "local-26b",
      "local",
      30,
      undefined,
      false,
      services.deltaBus,
      services.reasoningAssist ?? undefined,
      services.controls,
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

    const stepPromise = openAiModel.step(
      coderDef,
      {
        sessionId: liveSession.id,
        agentRunId: runId,
        objective: "Explain architecture",
        systemPrompt: "code",
        observations: [],
        steering: [],
        artifacts: { thinkingLevel: "high" },
      },
      [
        {
          name: "code_search.search",
          group: "search",
          description: "search",
          readOnly: true,
        },
      ],
    );

    await new Promise((resolve) => setTimeout(resolve, 25));
    services.controls.requestAnswerNow(liveSession.id, "just summarize");

    const stepResult = await stepPromise;
    expect(fetchCount).toBe(2);
    expect(requestBodies[0]?.reasoning_effort).toBe("high");
    expect(requestBodies.map((body) => body.max_tokens)).toEqual([2048, 1024]);
    expect(requestBodies[0]?.tools).toHaveLength(1);
    // Second call (after Answer Now) disabled tools and switched reasoning_effort to "none"!
    expect(requestBodies[1]?.tools).toBeUndefined();
    expect(requestBodies[1]?.reasoning_effort).toBe("none");
    expect(services.controls.isAnswerNowPending(liveSession.id)).toBe(false);
    expect(stepResult.step.type).toBe("final");
    if (stepResult.step.type === "final") {
      expect(stepResult.step.content).toContain("Immediate synthesized answer!");
    }
  });

  it("exposes all user slash commands in Open WebUI gateway and full control buttons in /monitor", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    const app = createApp(fixture.settings, new FakePlanningModel(), new FakeAgentModel());
    cleanups.push(async () => app.close());

    const sendChat = async (content: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        payload: {
          model: "scrapyard/demo (remote)",
          chat_id: "user-controls-chat",
          stream: false,
          messages: [{ role: "user", content }],
        },
      });
      expect(res.statusCode).toBe(200);
      return (
        (res.json() as { choices: { message: { content: string } }[] }).choices[0]?.message
          .content ?? ""
      );
    };

    expect(await sendChat("/help")).toContain("/ultracode");
    expect(await sendChat("/think high")).toContain("**high**");
    expect(await sendChat("/more check invariants")).toContain("**max**");
    expect(await sendChat("/queue Add benchmark script")).toContain("Queued follow-up prompt");
    expect(await sendChat("/queue")).toContain("Add benchmark script");
    expect(await sendChat("/queue clear")).toContain("Cleared 1 queued prompt");
    expect(await sendChat("/goal Keep API backwards-compatible")).toContain(
      "Added living sub-goal",
    );
    expect(await sendChat("/goals")).toContain("Keep API backwards-compatible");
    expect(await sendChat("/pause checking logs")).toContain("paused");
    expect(await sendChat("/now")).toContain("Immediate answer requested");
    expect(await sendChat("/ultracode")).toContain("UltraCode enabled");
    expect(await sendChat("/stop")).toContain("pause state cleared");
    expect(await sendChat("/compact")).toContain("Context compaction queued");

    // Verify /monitor renders every user control button
    const monitorRes = await app.inject({ method: "GET", url: "/monitor" });
    expect(monitorRes.statusCode).toBe(200);
    for (const id of [
      "pauseBtn",
      "continueBtn",
      "stopBtn",
      "retryBtn",
      "answerNowBtn",
      "thinkingSelect",
      "moreThinkingBtn",
      "ultracodeBtn",
      "queueBtn",
      "clearQueueBtn",
      "compactBtn",
    ]) {
      expect(monitorRes.body).toContain(id);
    }
  });
});
