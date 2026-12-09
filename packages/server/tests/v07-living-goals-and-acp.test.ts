import type { AgentDefinition, EventRecord, SubGoal, UiNotification } from "@scrapyard/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AcpAdapter } from "../src/acp/adapter.js";
import { createApp } from "../src/http/app.js";
import { projectUiNotification } from "../src/http/ui-projection.js";
import { RoutedAgentModel } from "../src/model/router.js";
import type { AgentModel, AgentStepGeneration, AgentToolDescriptor } from "../src/model/types.js";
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

describe("v0.7 living multi-goal mode, interactive approvals, ACP, and model-native profiles", () => {
  it("supports multiple simplified sub-goals, bidirectional revisions, and approval-gated agent supersede", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    const app = createApp(fixture.settings, new FakePlanningModel(), new FakeAgentModel());
    cleanups.push(async () => app.close());
    const services = app.services;

    const created = await app.inject({
      method: "POST",
      url: "/v1/sessions",
      payload: { repoId: "demo" },
    });
    const session = created.json() as { id: string };

    // 1. Set multiple concurrent simplified sub-goals with specialist verifiers
    const setRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/goals`,
      payload: {
        goals: [
          {
            title: "Add input validation for config loader",
            acceptanceCriteria: ["Reject negative ports", "Unit tests pass"],
            priority: "high",
            verifierAgent: "test-verifier",
          },
          {
            title: "Ensure no secret leakage in logs",
            acceptanceCriteria: ["API tokens are masked"],
            priority: "critical",
            verifierAgent: "security-verifier",
          },
        ],
        syncTasks: true,
      },
    });
    expect(setRes.statusCode).toBe(201);
    const goals = setRes.json() as SubGoal[];
    expect(goals).toHaveLength(2);
    expect(goals.map((g) => g.verifierAgent)).toEqual(["test-verifier", "security-verifier"]);
    expect(services.store.listTasks(session.id)).toHaveLength(2);

    const configGoal = goals[0];
    const securityGoal = goals[1];
    if (!configGoal || !securityGoal) {
      throw new Error("expected two goals");
    }

    // 2. User refines a goal directly
    const reviseRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/goals/revise`,
      payload: {
        reason: "Clarify port range upper bound",
        authoredBy: "user",
        operations: [
          {
            op: "refine",
            goalId: configGoal.id,
            acceptanceCriteria: ["Reject ports <= 0 or > 65535", "Unit tests pass"],
          },
        ],
        syncTasks: true,
      },
    });
    expect(reviseRes.statusCode).toBe(200);
    const afterUserRevise = reviseRes.json() as SubGoal[];
    expect(afterUserRevise.find((g) => g.id === configGoal.id)?.revision).toBe(2);

    // 3. Autonomous agent safe revision (`add` prerequisite) applies immediately without approval
    const orchestratorRunId = services.store.getOrchestratorRunId(session.id);
    if (!services.goals) {
      throw new Error("expected LivingGoalService");
    }
    const safeResult = await services.goals.proposeAgentRevision(
      {
        sessionId: session.id,
        agentRunId: orchestratorRunId,
        role: "coder",
        groups: ["search"],
      },
      {
        reason: "Discovered missing schema helper dependency",
        operations: [
          {
            op: "add",
            goal: {
              title: "Extract shared port validator helper",
              acceptanceCriteria: ["Pure function exported"],
              priority: "normal",
              verifierAgent: "test-verifier",
              dependsOn: [],
            },
          },
        ],
      },
    );
    expect(safeResult.applied).toBe(true);
    expect(safeResult.approvalId).toBeUndefined();
    expect(safeResult.goals).toHaveLength(3);

    // 4. Scope-changing agent revision (`supersede` a user-authored goal) pauses for interactive approval
    const supersedePromise = services.goals.proposeAgentRevision(
      {
        sessionId: session.id,
        agentRunId: orchestratorRunId,
        role: "coder",
        groups: ["search"],
      },
      {
        reason: "Existing logging pipeline already strips Authorization headers globally",
        operations: [
          {
            op: "supersede",
            goalId: securityGoal.id,
            reason: "Replace manual masking with middleware regression test",
            replacement: {
              title: "Add middleware redaction regression test",
              acceptanceCriteria: ["Verify Authorization header never logged"],
              priority: "high",
              verifierAgent: "security-verifier",
              dependsOn: [],
            },
          },
        ],
      },
    );

    // Wait a tick for the approval request to be registered
    await new Promise((resolve) => setTimeout(resolve, 20));
    const approvalsRes = await app.inject({
      method: "GET",
      url: `/v1/sessions/${session.id}/approvals`,
    });
    expect(approvalsRes.statusCode).toBe(200);
    const pending = (approvalsRes.json() as { id: string; status: string; tool: string }[]).filter(
      (a) => a.status === "pending",
    );
    expect(pending).toHaveLength(1);
    const approval = pending[0];
    if (!approval) {
      throw new Error("expected pending interactive approval");
    }
    expect(approval.tool).toBe("goals.propose_revision");

    // Approve remotely via REST -> resumes suspended agent call!
    const resolveRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/approvals/${approval.id}`,
      payload: { approved: true, note: "Good catch, proceed with middleware test" },
    });
    expect(resolveRes.statusCode).toBe(200);

    const supersedeOutcome = await supersedePromise;
    expect(supersedeOutcome.applied).toBe(true);
    expect(supersedeOutcome.approvalId).toBe(approval.id);
    const superseded = supersedeOutcome.goals.find((g) => g.id === securityGoal.id);
    expect(superseded?.status).toBe("SUPERSEDED");
    expect(superseded?.supersededBy).toBeTruthy();

    const eventTypes = services.store.listEvents(session.id).map((e) => e.eventType);
    expect(eventTypes).toEqual(
      expect.arrayContaining([
        "GOAL_CREATED",
        "GOAL_REVISED",
        "GOAL_REVISION_PROPOSED",
        "APPROVAL_REQUESTED",
        "APPROVAL_RESOLVED",
        "GOAL_SUPERSEDED",
      ]),
    );
  });

  it("dispatches parallel specialist verifiers per sub-goal and surfaces staleGoal revisions", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    const observedVerifiers: { definition: string; goalTitle: string }[] = [];
    const specialistVerifierModel: AgentModel = {
      modelId: "specialist-mock",
      step: async (definition, turn): Promise<AgentStepGeneration> => {
        const goalTitle = String(turn.artifacts.goalTitle ?? "");
        observedVerifiers.push({ definition: definition.name, goalTitle });
        if (definition.name === "test-verifier") {
          return {
            step: {
              type: "final",
              content: "All unit tests pass",
              artifact: { approved: true, reason: "Unit test suite green" },
            },
            promptTokens: 60,
            cachedTokens: 20,
            completionTokens: 15,
          };
        }
        return {
          step: {
            type: "final",
            content: "Target endpoint was removed in favor of OAuth middleware",
            artifact: {
              approved: false,
              staleGoal: true,
              reason: "Legacy basic-auth endpoint no longer exists",
              suggestedRevision: "Verify OAuth token validation instead of basic-auth header",
            },
          },
          promptTokens: 70,
          cachedTokens: 20,
          completionTokens: 25,
        };
      },
    };

    const app = createApp(fixture.settings, new FakePlanningModel(), specialistVerifierModel);
    cleanups.push(async () => app.close());
    const services = app.services;

    // Confirm scrapyard-goal-mode plugin loaded cleanly with 0 error diagnostics and specialist agents
    const goalPlugin = services.agentPlugins.get("scrapyard-goal-mode");
    expect(goalPlugin).toBeDefined();
    expect(services.agentPlugins.diagnostics().filter((d) => d.severity === "error")).toHaveLength(
      0,
    );
    expect(services.agentDefinitions.get("test-verifier").role).toBe("verifier");
    expect(services.agentDefinitions.get("security-verifier").role).toBe("verifier");

    const session = await services.engine.createSession("demo");
    await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/goals`,
      payload: {
        goals: [
          {
            title: "Verify unit test coverage",
            acceptanceCriteria: ["npm test passes"],
            verifierAgent: "test-verifier",
          },
          {
            title: "Audit basic-auth header parsing",
            acceptanceCriteria: ["Reject malformed basic-auth"],
            verifierAgent: "security-verifier",
          },
        ],
      },
    });

    const verifyRes = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/goals/verify`,
      payload: {},
    });
    expect(verifyRes.statusCode).toBe(200);
    const results = verifyRes.json() as {
      verifierAgent: string;
      approved: boolean;
      staleGoal: boolean;
      suggestedRevision?: string;
    }[];
    expect(results).toHaveLength(2);
    expect(observedVerifiers.map((v) => v.definition).sort()).toEqual([
      "security-verifier",
      "test-verifier",
    ]);

    const testResult = results.find((r) => r.verifierAgent === "test-verifier");
    const secResult = results.find((r) => r.verifierAgent === "security-verifier");
    expect(testResult?.approved).toBe(true);
    expect(secResult?.approved).toBe(false);
    expect(secResult?.staleGoal).toBe(true);
    expect(secResult?.suggestedRevision).toContain("OAuth");

    const finalGoals = services.store.listGoals(session.id);
    expect(finalGoals.find((g) => g.verifierAgent === "test-verifier")?.status).toBe("VERIFIED");
    expect(finalGoals.find((g) => g.verifierAgent === "security-verifier")?.status).toBe("ACTIVE");

    const eventTypes = services.store.listEvents(session.id).map((e) => e.eventType);
    expect(eventTypes).toContain("GOAL_VERIFIED");
    expect(eventTypes).toContain("GOAL_REVISION_PROPOSED");
  });

  it("bridges ACP JSON-RPC requests and streams Thread/Turn/Item UI notifications", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    const services = createServices(
      fixture.settings,
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    cleanups.push(async () => services.store.close());

    const notifications: UiNotification[] = [];
    const acp = new AcpAdapter(services, (note) => {
      notifications.push(note.params);
    });
    cleanups.push(async () => acp.close());

    const init = await acp.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect(init.error).toBeUndefined();
    expect(
      (init.result as { agentCapabilities: { livingGoals: boolean } }).agentCapabilities
        .livingGoals,
    ).toBe(true);

    const created = await acp.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "session/new",
      params: { repoId: "demo" },
    });
    const sessionId = (created.result as { sessionId: string }).sessionId;
    expect(sessionId).toBeTruthy();

    const goalsRes = await acp.handle({
      jsonrpc: "2.0",
      id: 3,
      method: "session/goals",
      params: {
        sessionId,
        goals: [{ title: "Keep greeting accurate", verifierAgent: "test-verifier" }],
      },
    });
    expect((goalsRes.result as { goals: SubGoal[] }).goals).toHaveLength(1);

    const promptRes = await acp.handle({
      jsonrpc: "2.0",
      id: 4,
      method: "session/prompt",
      params: { sessionId, prompt: "Update greeting", autoApprove: false },
    });
    expect((promptRes.result as { stopReason: string }).stopReason).toBe("awaiting_approval");

    // Verify Thread/Turn/Item UI notifications were streamed live over ACP session/update
    expect(notifications.some((n) => n.kind === "goal.updated")).toBe(true);
    expect(notifications.some((n) => n.kind === "thread.updated")).toBe(true);

    // Direct unit check on projectUiNotification for approval events
    const sampleApprovalEvent: EventRecord = {
      seq: 99,
      sessionId,
      agentRunId: "00000000-0000-4000-8000-000000000002",
      sessionSeq: 99,
      eventType: "APPROVAL_REQUESTED",
      sourceClient: "SYSTEM",
      checkpointSha: null,
      payload: { tool: "goals.propose_revision", summary: "Approve supersede" },
      payloadSha256: "0".repeat(64),
      createdAt: Date.now(),
    };
    const projected = projectUiNotification(sampleApprovalEvent);
    expect(projected.kind).toBe("approval.requested");
    expect(projected.summary).toContain("Approve supersede");
  });

  it("enforces model-native harnessProfile tool caps and exposes Living Goals in /monitor", async () => {
    const fixture = await fixtureWorkspace();
    cleanups.push(fixture.cleanup);

    const app = createApp(fixture.settings, new FakePlanningModel(), new FakeAgentModel());
    cleanups.push(async () => app.close());

    const capturedBodies: { tools?: unknown[]; messages?: { content?: string }[] }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      capturedBodies.push(
        JSON.parse(String(init?.body ?? "{}")) as {
          tools?: unknown[];
          messages?: { content?: string }[];
        },
      );
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "done",
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const routesJson = JSON.stringify({
      coder: {
        provider: "openai",
        baseUrl: "http://127.0.0.1:9999/v1",
        model: "small-model",
        apiKey: "test-key",
        harnessProfile: {
          maxTools: 4,
          patchStyle: "search-replace",
          maxRepairRounds: 3,
          compactionTriggerRatio: 0.6,
        },
      },
    });
    const routed = new RoutedAgentModel(
      new FakeAgentModel(),
      routesJson,
      fixture.settings,
      app.services.llamaContext,
    );
    expect(routed.profileForRoute("coder")?.maxRepairRounds).toBe(3);

    const mockTools: AgentToolDescriptor[] = Array.from({ length: 10 }, (_, idx) => ({
      name: `tool_${idx}`,
      group: "search",
      description: `Tool ${idx}`,
      readOnly: true,
    }));
    const coderDef: AgentDefinition = {
      name: "coder",
      role: "coder",
      description: "test",
      toolGroups: ["search"],
      toolNames: [],
      modelRoute: "coder",
      systemPrompt: "code",
      maxParallel: 1,
      bestOfN: 1,
    };
    await routed.step(
      coderDef,
      {
        sessionId: "00000000-0000-4000-8000-000000000001",
        agentRunId: "00000000-0000-4000-8000-000000000002",
        objective: "test",
        systemPrompt: "code",
        observations: [],
        steering: [],
        artifacts: {},
      },
      mockTools,
    );
    const capturedBody = capturedBodies[0];
    expect(capturedBody?.tools).toHaveLength(4);
    expect(JSON.stringify(capturedBody?.messages ?? [])).toContain("search-replace");

    // Verify /monitor exposes Living Multi-Goals & Pending Interactive Approvals
    const monitorRes = await app.inject({ method: "GET", url: "/monitor" });
    expect(monitorRes.statusCode).toBe(200);
    expect(monitorRes.body).toContain("Pending Interactive Approvals");
    expect(monitorRes.body).toContain("Living Multi-Goals");
    expect(monitorRes.body).toContain("verifyGoalsBtn");
  });
});
