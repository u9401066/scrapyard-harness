// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { setGoalsRequestSchema, workspaceIntegrationsSchema } from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { probeAssembly } from "./assembly-probe.js";
import { createPlan, FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

const route = "/v1/workspace/integrations";
let f: Awaited<ReturnType<typeof fixtureWorkspace>>,
  app: ReturnType<typeof createApp>,
  model: FakeAgentModel;
let headers: { authorization: string };
const make = () => createApp(f.settings, new FakePlanningModel(), model);
const pair = () => ({
  authorization: "Bearer " + new WebAccess(app.services.store.database).issueDevice().token,
});
const get = (id?: string) => app.inject({ url: route + (id ? "?sessionId=" + id : ""), headers });
const post = (payload: object) => app.inject({ url: route, method: "POST", headers, payload });
const read = async (id?: string) => workspaceIntegrationsSchema.parse((await get(id)).json());
beforeEach(async () => {
  f = await fixtureWorkspace();
  model = new FakeAgentModel();
  f.settings.apiToken = "fixture-only";
  app = make();
  headers = pair();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  await f.cleanup();
});

it("[integrations.catalog] projects roles, installed skills and real hook matchers without running or exposing them", async () => {
  const { engine, skills, backend } = app.services;
  const session = await engine.createSession("demo");
  const file = path.join(session.worktreePath, "scrapyard.manifest.yaml");
  const activate = vi.spyOn(skills, "activate"),
    command = vi.spyOn(backend, "runCommand");
  await fs.writeFile(
    file,
    "hooks:\n  pre_tool_use:\n    - matcher: apply_patch\n      command: private-command\n  on_stop:\n    - matcher: /sensitive/path\n      command: never-run\n    - matcher: private-marker\n      command: never-run\n",
  );
  const global = await read();
  expect(global).toMatchObject({ sessionId: null, hookStatus: "no-project", canActivate: false });
  expect(global.plugins.map((p) => p.name)).toContain("scrapyard-core");
  expect(global.skills.some((s) => s.name === "filesystem")).toBe(true);
  const res = await get(session.id);
  expect(res.statusCode).toBe(200);
  expect(res.headers["cache-control"]).toContain("no-store");
  expect(res.body).not.toMatch(
    /private-command|never-run|private-marker|sensitive\/path|"instructions":|worktreePath|agent-plugin:\/\//,
  );
  expect(res.body).not.toContain(f.root);
  const data = workspaceIntegrationsSchema.parse(res.json());
  expect(data.hookStatus).toBe("ready");
  expect(data.hooks).toContainEqual({
    phase: "pre_tool_use",
    matcher: "apply_patch",
    builtIn: false,
  });
  expect(data.hooks).toContainEqual({
    phase: "post_tool_use",
    matcher: "apply_patch",
    builtIn: true,
  });
  const preview = await post({
    action: "preview",
    objective: "rename symbol in source.ts",
    sessionId: session.id,
  });
  expect(preview.statusCode).toBe(200);
  expect(
    workspaceIntegrationsSchema.parse(preview.json()).agents.find((a) => a.role === "coder")
      ?.selected,
  ).toContain("lsp_refactor");
  expect(preview.body).not.toContain("source.ts");
  expect(activate).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
  await fs.writeFile(file, "hooks: [");
  expect((await read(session.id)).hookStatus).toBe("invalid");
  await fs.unlink(file);
  await fs.symlink(path.join(f.repoPath, "hello.txt"), file);
  expect((await read(session.id)).hookStatus).toBe("invalid");
});
it("[integrations.access] narrows device grants and requires approval with strict inputs on a real coding session", async () => {
  const chat = await app.services.engine.createSession();
  expect((await read(chat.id)).canActivate).toBe(false);
  expect((await app.inject({ url: route })).statusCode).toBe(401);
  for (const url of ["/v1/plugins", "/v1/skills", "/v1/plugins/diagnostics", route + "/reload"])
    expect((await app.inject({ url, headers })).statusCode).toBe(401);
  expect((await get(randomUUID())).statusCode).toBe(404);
  const set = {
    action: "set-plugin",
    name: "scrapyard-code-search",
    sessionId: chat.id,
    enabled: false,
    approved: true,
  };
  expect((await post(set)).statusCode).toBe(409);
  for (const bad of [
    { approved: false },
    { approved: undefined },
    { sessionId: undefined },
    { action: "install" },
    { command: "npm" },
    { name: "../extra" },
    { worktreePath: f.root },
  ])
    expect((await post({ ...set, ...bad })).statusCode).toBe(400);
  expect(
    (
      await post({
        action: "check-mcp",
        approved: true,
        id: "fake",
        url: "https://invalid.example/",
      })
    ).statusCode,
  ).toBe(400);
  expect((await post({ action: "check-mcp", approved: true, id: "fake" })).statusCode).toBe(409);
  expect((await post({ action: "preview", objective: "x".repeat(2001) })).statusCode).toBe(400);
  new WebAccess(app.services.store.database).forget(headers.authorization.slice(7));
  expect((await get()).statusCode).toBe(401);
  expect((await post(set)).statusCode).toBe(401);
});
it("[integrations.skills] activates one reviewed skill only in its session, handles shadowing and blocks symlink escapes", async () => {
  const { engine, store } = app.services;
  const session = await engine.createSession("demo"),
    other = await engine.createSession("demo");
  const root = path.join(session.worktreePath, ".agents");
  const folder = path.join(root, "skills", "filesystem");
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(
    path.join(folder, "SKILL.md"),
    "---\nname: filesystem\ndescription: token hidden-marker\n---\nsynthetic-body",
  );
  const catalog = await read(session.id);
  expect(catalog.skills.filter((s) => s.name === "filesystem")).toEqual([
    { name: "filesystem", source: "project", description: "", pending: false },
  ]);
  expect(store.listSteering(session.id)).toEqual([]);
  const request = {
    action: "activate-skill",
    name: "filesystem",
    source: "project",
    sessionId: session.id,
    approved: true,
  };
  expect((await post({ ...request, source: "scrapyard-core" })).statusCode).toBe(409);
  expect((await post({ ...request, instructions: "no" })).statusCode).toBe(400);
  const response = await post(request);
  expect(response.statusCode).toBe(200);
  expect(response.body).not.toMatch(/synthetic-body|hidden-marker/);
  expect(
    workspaceIntegrationsSchema.parse(response.json()).skills.find((s) => s.name === "filesystem")
      ?.pending,
  ).toBe(true);
  expect((await post(request)).statusCode).toBe(200);
  expect(store.listSteering(session.id, true)).toHaveLength(1);
  expect(store.listSteering(session.id, true)[0]?.content).toContain("synthetic-body");
  expect(store.listSteering(other.id)).toEqual([]);
  expect(JSON.stringify(store.listEvents(session.id))).not.toContain("synthetic-body");
  expect(store.getSession(session.id).workflowMode).toBe("PLAN");
  await fs.rename(path.join(folder, "SKILL.md"), path.join(root, "aliased.md"));
  await fs.symlink(path.join(root, "aliased.md"), path.join(folder, "SKILL.md"));
  expect((await post(request)).statusCode).toBe(409);
  expect(store.listSteering(session.id, true)).toHaveLength(1);
  await fs.rename(root, path.join(f.root, "outside"));
  await fs.symlink(path.join(f.root, "outside"), root);
  expect((await read(session.id)).skills.find((s) => s.name === "filesystem")?.source).toBe(
    "scrapyard-core",
  );
  expect((await post(request)).statusCode).toBe(409);
  expect((await post({ ...request, source: "scrapyard-core" })).statusCode).toBe(200);
  expect(store.listSteering(session.id, true)).toHaveLength(2);
});
it("[integrations.mcp] lists only on explicit single-server checks and enforces session restrictions during search and call", async () => {
  const remote = createApp(
    { ...f.settings, apiToken: "", databasePath: path.join(f.root, "remote.sqlite3") },
    new FakePlanningModel(),
  );
  try {
    // A registered endpoint cannot turn a check into a request to another URL.
    remote.post("/private-test-route", async (_request, reply) =>
      reply.code(307).header("location", "/mcp").send(),
    );
    const base = await remote.listen({ host: "127.0.0.1", port: 0 });
    const allowed = "scrapyard_list_plugins";
    f.settings.mcpServersJson = JSON.stringify([
      { name: "self", url: base + "/mcp", tools: [allowed] },
      { name: "broken", url: base + "/private-test-route" },
    ]);
    await app.close();
    app = make();
    const { engine, mcpHub } = app.services;
    const session = await engine.createSession("demo"),
      sibling = await engine.createSession("demo");
    const dispatch = vi.spyOn(mcpHub, "catalog");
    const initial = await read(session.id);
    expect(initial.mcp.every((s) => s.status === "idle")).toBe(true);
    expect(initial.agents.flatMap((a) => a.eligible)).toContain("mcp.call");
    expect(dispatch).not.toHaveBeenCalled();
    const check = { action: "check-mcp", sessionId: session.id, id: "self", approved: true };
    expect((await post({ ...check, approved: false })).statusCode).toBe(400);
    expect(dispatch).not.toHaveBeenCalled();
    const response = await post(check);
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain(base);
    expect(response.body).not.toContain("private-test-route");
    expect(response.json().mcp[0]).toMatchObject({ status: "connected", tools: [allowed] });
    expect(response.json().mcp.slice(1)).toEqual(initial.mcp.slice(1));
    const failure = await post({ ...check, id: "broken" });
    expect(failure.json().mcp[1].status).toBe("failed");
    expect(failure.body).not.toContain(base);
    const toggle = { ...check, action: "set-mcp", enabled: false };
    expect((await post(toggle)).json().mcp[0]).toMatchObject({ enabled: false, tools: [] });
    expect((await post(check)).statusCode).toBe(409);
    const scope = {
      sessionId: session.id,
      agentRunId: "fixture",
      role: "coder",
      groups: ["mcp"],
    } as const;
    expect(
      await mcpHub.call("mcp", "__search_tools__", { query: "list", server: "self" }, scope),
    ).toMatchObject({ totalIndexed: 0 });
    await expect(mcpHub.call("mcp", allowed, { server: "self" }, scope)).rejects.toThrow(
      "disabled",
    );
    expect(
      await mcpHub.call(
        "mcp",
        "__search_tools__",
        { query: "list", server: "self" },
        { ...scope, sessionId: sibling.id },
      ),
    ).toMatchObject({ totalIndexed: 1 });
    for (const { id } of initial.mcp.slice(1))
      expect((await post({ ...toggle, id })).statusCode).toBe(200);
    const blocked = await read(session.id);
    for (const agent of blocked.agents) {
      expect([...agent.selected, ...agent.eligible]).not.toContain("mcp.call");
      expect([...agent.selected, ...agent.eligible]).not.toContain("mcp.search_tools");
    }
    await app.close();
    app = make();
    expect((await read(session.id)).mcp[0]?.enabled).toBe(false);
    expect((await post({ ...toggle, enabled: true })).json().mcp[0].enabled).toBe(true);
    expect((await read(session.id)).agents.flatMap((a) => a.eligible)).toContain("mcp.call");
    expect((await post(check)).json().mcp[0].tools).toEqual([allowed]);
  } finally {
    await app.services.mcpHub.close();
    await remote.close();
  }
});
it("[integrations.plugins] persists opt-outs, preserves protected checks and enforces a revocation during an in-flight step", async () => {
  const session = await app.services.engine.createSession("demo"),
    other = await app.services.engine.createSession("demo");
  const request = {
    action: "set-plugin",
    sessionId: session.id,
    name: "scrapyard-code-search",
    approved: true,
    enabled: false,
  };
  for (const name of [
    "scrapyard-core",
    "scrapyard-code-hygiene",
    "scrapyard-code-mutate",
    "scrapyard-lsp-verify",
    "unknown",
  ])
    expect((await post({ ...request, name })).statusCode).toBe(409);
  const first = await post(request);
  expect(first.statusCode).toBe(200);
  await post(request);
  expect(
    app.services.store
      .listEvents(session.id)
      .filter((e) => e.eventType === "INTEGRATION_ACCESS_CHANGED"),
  ).toHaveLength(1);
  await app.close();
  app = make();
  const report = await read(session.id);
  expect(report.pluginControls.find((p) => p.name === request.name)?.enabled).toBe(false);
  const coder = report.agents.find((a) => a.role === "coder")!;
  expect(coder.eligible).not.toContain("code_search.search");
  expect(coder.blocked).toContainEqual({ name: "code_search.search", reason: "session" });
  expect(coder.selected).not.toContain("code_search.search");
  expect(coder.selected).toContain("apply_patch");
  expect((await read(other.id)).agents.find((a) => a.role === "coder")!.selected).toContain(
    "code_search.search",
  );
  expect((await post({ ...request, enabled: true })).statusCode).toBe(200);
  const { engine, codeSearch } = app.services;
  const search = vi.spyOn(codeSearch!, "search");
  const fake = new FakeAgentModel();
  let firstStep = true;
  const seen: string[][] = [];
  let resultAfterRevocation = false;
  vi.spyOn(model, "step").mockImplementation(async (def, turn, tools) => {
    if (def.role === "coder") {
      seen.push(tools.map((t) => t.name));
      if (firstStep) {
        firstStep = false;
        await post(request);
        return {
          step: {
            type: "tool",
            call: {
              name: "code_search.search",
              id: randomUUID(),
              arguments: { query: "hello" },
              group: "search",
            },
          },
          promptTokens: 10,
          completionTokens: 10,
          cachedTokens: 0,
        };
      }
      resultAfterRevocation = turn.observations.some(
        (o) => o.ok === false && o.name === "code_search.search",
      );
    }
    return fake.step(def, turn, tools);
  });
  await engine.submitPlan(session.id, createPlan());
  await engine.resolveApproval(session.id, true);
  const act = await app.inject({
    method: "POST",
    url: "/v1/sessions/" + session.id + "/act",
    headers,
    payload: { profile: "fast" },
  });
  expect(act.statusCode).toBe(200);
  expect(seen[0]).toContain("code_search.search");
  expect(seen[1]).not.toContain("code_search.search");
  expect(resultAfterRevocation).toBe(true);
  expect(search).not.toHaveBeenCalled();
  expect(act.json().completedTaskIds).toHaveLength(1);
});

it("[integrations.goals] a subgoal verifier respects initial restrictions and a revocation while the model is responding", async () => {
  const { engine, goals, gitWorkflow } = app.services;
  const session = await engine.createSession("demo");
  goals!.setGoals(
    session.id,
    setGoalsRequestSchema.parse({
      goals: [
        {
          title: "Check greeting",
          acceptanceCriteria: ["Greeting matches"],
          verifierAgent: "verifier",
        },
      ],
    }),
  );
  const disable = (name: string) =>
    post({
      action: "set-plugin",
      name,
      sessionId: session.id,
      approved: true,
      enabled: false,
    });
  expect((await disable("scrapyard-code-search")).statusCode).toBe(200);
  const log = vi.spyOn(gitWorkflow!, "log");
  const fallback = new FakeAgentModel();
  const calls: string[][] = [];
  let rejected = false;
  vi.spyOn(model, "step").mockImplementation(async (def, turn, tools) => {
    calls.push(tools.map((tool) => tool.name));
    if (calls.length === 1) {
      await disable("scrapyard-git-workflow");
      return {
        step: {
          type: "tool",
          call: { id: randomUUID(), name: "git.log", arguments: {}, group: "git" },
        },
        promptTokens: 10,
        completionTokens: 10,
        cachedTokens: 0,
      };
    }
    rejected = turn.observations.some((o) => !o.ok && o.name === "git.log");
    return fallback.step(def, turn, tools);
  });
  const outcomes = await goals!.verifySubGoals(session.id);
  expect(calls).toHaveLength(2);
  expect(calls[0]).not.toContain("code_search.symbol_nav");
  expect(calls[0]).toContain("git.log");
  expect(calls[1]).not.toContain("git.log");
  expect(calls[1]).toContain("code_hygiene");
  expect(rejected).toBe(true);
  expect(log).not.toHaveBeenCalled();
  expect(outcomes[0]?.approved).toBe(true);
});

it("[integrations.models] uses the scheduler's configured role routes and withholds endpoints, keys and absolute paths", async () => {
  await app.close();
  f.settings.modelName = "namespace/default-model.gguf";
  f.settings.modelRoutesJson = JSON.stringify({
    coder: {
      model: "organization/revision/Inkling-2-Mini-UD-IQ4_XS.gguf",
      baseUrl: "https://synthetic.invalid/v1",
      apiKey: "private-route-key",
    },
    verifier: { model: "/outside/private-model.gguf" },
    explorer: { model: "sk-test-private-value" },
  });
  app = createApp(f.settings, new FakePlanningModel());
  const send = vi.spyOn(globalThis, "fetch");
  const report = await read();
  expect(report.modelRoutes).toContainEqual({
    agent: "coder",
    route: "coder",
    model: "Inkling-2-Mini-UD-IQ4_XS.gguf",
    fallback: false,
  });
  expect(report.modelRoutes).toContainEqual({
    agent: "verifier",
    route: "verifier",
    model: null,
    fallback: false,
  });
  expect(report.modelRoutes).toContainEqual({
    agent: "explorer",
    route: "explorer",
    model: null,
    fallback: false,
  });
  expect(JSON.stringify(report)).not.toMatch(
    /private-model|outside|sk-test|private-route|synthetic\.invalid|namespace\/|organization\//,
  );
  expect(send).not.toHaveBeenCalled();
  await app.close();
  f.settings.modelRoutesJson = JSON.stringify({
    coder: { model: "https://synthetic.invalid/private" },
    explorer: { model: "192.0.2.9" },
  });
  app = createApp(f.settings, new FakePlanningModel());
  const next = await read();
  expect(next.modelRoutes.find((r) => r.agent === "explorer")?.model).toBeNull();
  expect(next.modelRoutes).toContainEqual({
    agent: "coder",
    route: "coder",
    model: null,
    fallback: false,
  });
  expect(next.modelRoutes).toContainEqual({
    agent: "verifier",
    route: "verifier",
    model: "default-model.gguf",
    fallback: true,
  });
  expect(send).not.toHaveBeenCalled();
});

it("[assembly.trace] keeps failed and successful tool attempts and lease recovery scoped after restart, with no payloads", async () => {
  const { engine, store, multiAgent } = app.services;
  const session = await engine.createSession("demo");
  const id = session.id;
  const other = await engine.createSession("demo");
  const catalog = await read();
  expect(catalog.assembly?.blocks.find((b) => b.name === "scrapyard-toon")).toMatchObject({
    layer: "core",
    interfaces: expect.arrayContaining(["codec", "skill"]),
  });
  expect(catalog.assembly?.blocks.find((b) => b.name === "scrapyard-context")).toMatchObject({
    layer: "core",
    interfaces: expect.arrayContaining(["context"]),
  });
  expect(
    catalog.assembly?.blocks.find((b) => b.name === "scrapyard-structural-review")?.interfaces,
  ).toEqual(expect.arrayContaining(["review", "merge"]));
  expect(catalog.assembly?.attempts).toEqual([]);
  expect(catalog.agents.find((a) => a.name === "coder")?.provider).toBe("scrapyard-core");
  await engine.generatePlan(id, "Update greeting");
  await engine.resolveApproval(id, true);
  const fallback = model.step.bind(model);
  vi.spyOn(model, "step").mockImplementation(async (definition, turn, tools) => {
    if (definition.role !== "coder" || turn.observations.length >= 2)
      return fallback(definition, turn, tools);
    return {
      step: {
        type: "tool",
        call: {
          id: randomUUID(),
          name: "filesystem.read_file",
          group: "filesystem",
          arguments: { path: turn.observations.length ? "hello.txt" : "private-attempt.txt" },
        },
      },
      promptTokens: 11,
      cachedTokens: 0,
      completionTokens: 5,
    };
  });
  expect((await multiAgent.executeReadyTasks(id)).completedTaskIds).toHaveLength(1);
  const stale = store.createAgentRun({
    sessionId: id,
    role: "coder",
    modelId: "private-model",
    parentRunId: store.getOrchestratorRunId(id),
    worktreePath: session.worktreePath,
    leaseDurationMs: 1,
  });
  await new Promise((resolve) => setTimeout(resolve, 8));
  store.recoverExpiredAgentRun(stale);
  store.recoverExpiredAgentRun(stale);
  const trace = (await read(id)).assembly;
  expect(trace?.attempts).toContainEqual({
    role: "coder",
    tool: "filesystem.read_file",
    returned: 1,
    failed: 1,
    blocked: 0,
  });
  expect(trace?.strategies).toContainEqual(
    expect.objectContaining({ role: "coder", strategy: "sliding", steps: 3, measured: 0 }),
  );
  expect(trace).toMatchObject({ recovered: 1, failures: 1 });
  expect(JSON.stringify(trace)).not.toMatch(
    /private-attempt|private-model|hello\.txt|arguments|content|output|worktree/i,
  );
  expect((await read(other.id)).assembly).toMatchObject({
    attempts: [],
    failures: 0,
    recovered: 0,
  });
  await app.close();
  app = make();
  expect((await read(id)).assembly).toEqual(trace);
});

it("[assembly.probe] replays the published search ablation on scoped DSH tools with a fallback scan", async () => {
  const result = await probeAssembly();
  expect(result).toEqual(
    JSON.parse(
      await fs.readFile(
        new URL("../../../apps/chat-ui/src/lib/components/assembly-fixture.json", import.meta.url),
        "utf8",
      ),
    ),
  );
  expect(result.totals).toMatchObject([
    { enabled: false, exact: 3, calls: 6, errors: 0 },
    { enabled: true, exact: 3, calls: 3, errors: 0 },
  ]);
  expect(result.regressed).toBe(0);
});
