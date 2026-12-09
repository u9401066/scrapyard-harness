import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/http/app.js";
import { createPlan, FakePlanningModel, fixtureWorkspace, helloPatch } from "./helpers.js";

describe("HTTP control plane", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("shares one validated contract across create, plan, patch, and resume routes", async () => {
    const app = createApp(fixture.settings, new FakePlanningModel());
    const created = await app.inject({
      method: "POST",
      url: "/v1/sessions",
      payload: { repoId: "demo", externalChatId: "remote-1" },
    });
    expect(created.statusCode).toBe(201);
    const session = created.json<{
      id: string;
      workflowMode: "PLAN" | "ACT";
    }>();

    const plan = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/plan/manual`,
      payload: { plan: createPlan("Append scrapyard") },
    });
    expect(plan.statusCode).toBe(200);

    const approval = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/approval`,
      payload: { approved: true },
    });
    expect(approval.statusCode).toBe(200);
    expect(approval.json().workflowMode).toBe("ACT");

    const patched = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/tools/apply_patch`,
      payload: { patch: helloPatch() },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().ok).toBe(true);

    const events = await app.inject({
      method: "GET",
      url: `/v1/sessions/${session.id}/events?afterSeq=0&limit=100`,
    });
    expect(events.statusCode).toBe(200);
    expect(events.json().map((event: { eventType: string }) => event.eventType)).toEqual(
      expect.arrayContaining(["PLAN_CREATED", "PLAN_APPROVED", "TOOL_RESULT"]),
    );

    const resumed = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/resume`,
    });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json()).toEqual({ state: "idle", toolResult: null });
    const route = await app.inject({
      method: "GET",
      url: `/v1/sessions/${session.id}/task-route`,
    });
    expect(route.statusCode).toBe(200);
    expect(route.json()).toMatchObject({
      sessionId: session.id,
      workflowMode: "ACT",
      steps: [expect.objectContaining({ status: "PENDING" })],
    });
    await app.close();
  });

  it("returns an explicit policy error for extra or unsafe fields", async () => {
    const app = createApp(fixture.settings, new FakePlanningModel());
    const invalid = await app.inject({
      method: "POST",
      url: "/v1/sessions",
      payload: { repoId: "demo", unexpected: true },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json<{ kind: string }>()).toMatchObject({
      kind: "validation_error",
    });
    await app.close();
  });

  it("binds Open WebUI chat_id and streams slash-command state over SSE", async () => {
    const app = createApp(fixture.settings, new FakePlanningModel());
    const plan = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      payload: {
        model: "scrapyard/demo (remote)",
        chat_id: "webui-chat-1",
        stream: false,
        messages: [{ role: "user", content: "/plan Append scrapyard" }],
      },
    });
    expect(plan.statusCode).toBe(200);
    expect(plan.json().choices[0].message.content).toContain("PlanSpec");

    const approval = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      payload: {
        model: "scrapyard/demo (remote)",
        chat_id: "webui-chat-1",
        stream: false,
        messages: [{ role: "user", content: "/approve" }],
      },
    });
    expect(approval.statusCode).toBe(200);
    expect(approval.json().choices[0].message.content).toContain("ACT");

    const tasks = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      payload: {
        model: "scrapyard/demo (remote)",
        chat_id: "webui-chat-1",
        stream: false,
        messages: [{ role: "user", content: "/tasks" }],
      },
    });
    expect(tasks.statusCode).toBe(200);
    expect(tasks.json().choices[0].message.content).toContain("Update hello.txt");

    const skills = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      payload: {
        model: "scrapyard/demo (remote)",
        chat_id: "webui-chat-1",
        stream: false,
        messages: [{ role: "user", content: "/skills" }],
      },
    });
    expect(skills.statusCode).toBe(200);
    expect(skills.json().choices[0].message.content).toContain("scrapyard-code-search");

    const activated = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      payload: {
        model: "scrapyard/demo (remote)",
        chat_id: "webui-chat-1",
        stream: false,
        messages: [{ role: "user", content: "/skill code-search" }],
      },
    });
    expect(activated.statusCode).toBe(200);
    expect(activated.json().choices[0].message.content).toContain("Activated skill");

    const status = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      payload: {
        model: "scrapyard/demo (remote)",
        chat_id: "webui-chat-1",
        stream: true,
        messages: [{ role: "user", content: "/status" }],
      },
    });
    expect(status.statusCode).toBe(200);
    expect(status.headers["content-type"]).toContain("text/event-stream");
    expect(status.body).toContain('"object":"chat.completion.chunk"');
    expect(status.body).toContain("[DONE]");
    await app.close();
  });
});
