import { createContext, runInContext } from "node:vm";
import { ScrapyardClient } from "@scrapyard/client";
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

  it("[approval.revision] rejects stale approvals, rejection and unversioned ACT without deciding a replacement plan", async () => {
    const app = createApp(fixture.settings, new FakePlanningModel());
    const { engine, store } = app.services;
    try {
      const { id } = await engine.createSession("demo");
      const route = async () =>
        (await app.inject({ url: "/v1/sessions/" + id + "/task-route" })).json();
      const decide = (payload: object) =>
        app.inject({ method: "POST", url: "/v1/sessions/" + id + "/approval", payload });
      await engine.submitPlan(id, createPlan("alpha"));
      const first = await route();
      await engine.submitPlan(id, createPlan("beta"));
      const next = await route();
      expect(next.planSeq).toBeGreaterThan(first.planSeq);
      const goals = [
        { title: "unreviewed", verifierAgent: "verifier", acceptanceCriteria: ["not in plan"] },
      ];
      const set = await app.inject({
        method: "POST",
        url: "/v1/sessions/" + id + "/goals",
        payload: { goals },
      });
      expect(set.statusCode).toBe(409);
      const revise = await app.inject({
        method: "POST",
        url: "/v1/sessions/" + id + "/goals/revise",
        payload: {
          operations: [{ op: "add", goal: goals[0] }],
          reason: "scope",
          authoredBy: "user",
          syncTasks: true,
        },
      });
      expect(revise.statusCode).toBe(409);
      expect(store.listGoals(id)).toEqual([]);
      expect((await route()).steps).toEqual(next.steps);
      expect((await decide({ approved: true })).statusCode).toBe(400);
      for (const approved of [true, false])
        expect((await decide({ approved, planSeq: first.planSeq })).statusCode).toBe(409);
      for (const content of ["/act", "/approve", "/reject", "/act " + first.planSeq]) {
        const r = await app.inject({
          method: "POST",
          url: "/v1/sessions/" + id + "/chat",
          payload: { content },
        });
        expect(r.statusCode).toBe(409);
      }
      expect((await route()).status).toBe("WAITING_APPROVAL");
      expect(
        store
          .listEvents(id)
          .filter((e) => ["PLAN_APPROVED", "PLAN_REJECTED"].includes(e.eventType)),
      ).toHaveLength(0);
      expect((await decide({ approved: true, planSeq: next.planSeq })).statusCode).toBe(200);
      expect(store.listEvents(id).at(-1)?.payload).toMatchObject({
        approved: true,
        planSeq: next.planSeq,
      });
    } finally {
      await app.close();
    }
  });

  it("includes the reviewed plan number and verification steps on every chat planning path", async () => {
    const app = createApp(fixture.settings, new FakePlanningModel());
    try {
      for (const content of [
        "update greeting",
        "/plan update greeting",
        "/ultracode update greeting",
      ]) {
        const chat_id = crypto.randomUUID();
        const chat = async (content: string) =>
          (
            await app.inject({
              method: "POST",
              url: "/v1/chat/completions",
              payload: {
                model: "scrapyard/demo (remote)",
                chat_id,
                stream: false,
                messages: [{ role: "user", content }],
              },
            })
          ).json().choices[0].message.content;
        const text = await chat(content);
        const seq = /Plan #(\d+)/.exec(text)?.[1];
        expect(seq).toBeTruthy();
        for (const answer of [text, await chat("/tasks")]) {
          expect(answer).toContain("/approve " + seq);
          expect(answer).toContain("/reject " + seq);
          expect(answer).toContain("Verify:");
        }
        expect(await chat("/reject " + seq)).toContain("Plan rejected");
      }
    } finally {
      await app.close();
    }
  });
  it("applies one provider budget across plan and sub-goal verification", async () => {
    const app = createApp(
      { ...fixture.settings, maxTokensPerSession: 100 },
      new FakePlanningModel(),
    );
    try {
      const { engine, goals, store } = app.services;
      const { id } = await engine.createSession("demo");
      await engine.generatePlan(id, "review");
      const result = await app.inject({
        url: "/v1/sessions/" + id + "/goals",
        method: "POST",
        payload: {
          goals: [
            { title: "Check greeting", acceptanceCriteria: ["matches"], verifierAgent: "verifier" },
          ],
          syncTasks: false,
        },
      });
      expect(result.statusCode).toBe(201);
      expect((await goals?.verifySubGoals(id))?.[0]?.reason).toContain("token budget exceeded");
      expect(
        store.listEvents(id).find((e) => e.eventType === "BUDGET_EXCEEDED")?.payload.usedTokens,
      ).toBe(130);
    } finally {
      await app.close();
    }
  });

  it("explains monitor authentication and creates one session after unlocking the catalog", async () => {
    const app = createApp(
      { ...fixture.settings, apiToken: "monitor-fixture" },
      new FakePlanningModel(),
    );
    try {
      const base = await app.listen({ host: "127.0.0.1", port: 0 });
      const html = (await app.inject({ method: "GET", url: "/monitor" })).body;
      const script = /<script>([\s\S]+?)<\/script>/.exec(html)?.[1];
      if (!script) throw new Error("monitor script missing");
      const elements = new Map<string, { value: string; textContent: string; disabled: boolean }>();
      function element(id: string) {
        const el = elements.get(id) ?? { value: "", textContent: "", disabled: false };
        elements.set(id, el);
        return el;
      }
      const sockets: string[] = [];
      const browser = createContext({
        document: { getElementById: element, querySelectorAll: () => [] },
        location: new URL(base),
        WebSocket: class {
          constructor(url: string) {
            sockets.push(url);
          }
        },
        fetch: (url: string, init: RequestInit) => fetch(new URL(url, base), init),
      });
      await runInContext(script, browser);
      expect(element("createBtn").disabled).toBe(true);
      expect(element("createStatus").textContent).toContain("Enter a valid API token");
      element("token").value = "monitor-fixture";
      await runInContext('$("connectionForm").onsubmit({ preventDefault() {} })', browser);
      expect(element("createBtn").disabled).toBe(false);
      element("repoSelect").value = "demo";
      await runInContext(
        'Promise.all([$("createBtn").onclick(), $("createBtn").onclick()])',
        browser,
      );
      const sessions = app.services.engine.listSessions();
      expect(sessions).toHaveLength(1);
      expect(element("createStatus").textContent).toContain(sessions[0]?.id);
      expect(sockets).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it("accepts JSON and bodyless controls from the monitor and REST client", async () => {
    const app = createApp(fixture.settings, new FakePlanningModel());
    try {
      const base = await app.listen({ host: "127.0.0.1", port: 0 });
      const html = (await app.inject({ method: "GET", url: "/monitor" })).body;
      const script = /<script>([\s\S]+?)<\/script>/.exec(html)?.[1];
      if (!script) throw new Error("monitor script missing");
      const browser = createContext({
        document: { getElementById: () => ({ value: "" }), querySelectorAll: () => [] },
        fetch: (url: string, init: RequestInit) => fetch(new URL(url, base), init),
      });
      await runInContext(script, browser);
      const monitorApi = runInContext("api", browser);
      const client = new ScrapyardClient(base);
      const session = await client.createSession("demo");
      const route = `/v1/sessions/${session.id}`;
      expect(await monitorApi(`${route}/pause`, { method: "POST", body: "{}" })).toMatchObject({
        paused: true,
      });
      await monitorApi(`${route}/stop`, { method: "POST" });
      expect((await client.controls(session.id)).paused).toBe(false);
      await client.pause(session.id);
      await client.stop(session.id);
      expect((await client.controls(session.id)).paused).toBe(false);
    } finally {
      await app.close();
    }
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
      payload: { approved: true, planSeq: app.services.store.currentPlanSeq(session.id) },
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
        messages: [
          {
            role: "user",
            content: "/approve " + /Plan #(\d+)/.exec(plan.json().choices[0].message.content)?.[1],
          },
        ],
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
