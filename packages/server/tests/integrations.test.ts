// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  assemblyHistorySchema,
  assemblyPageSize,
  setGoalsRequestSchema,
  workspaceIntegrationsSchema,
} from "@scrapyard/protocol";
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
  await engine.resolveApproval(session.id, true, engine.store.currentPlanSeq(session.id));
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
      baseUrl: "https://127.0.0.1:9021/v1",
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
  await engine.resolveApproval(id, true, engine.store.currentPlanSeq(id));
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

const recipe = (payload: object) =>
  app.inject({ url: "/v1/workspace/recipes", method: "POST", headers, payload });
const board = (sessionId: string) =>
  app.inject({
    url: "/v1/workspace/workflow",
    method: "POST",
    headers,
    payload: { action: "read", sessionId },
  });

it("[recipes.project] uses the scheduler's project role, route and tool ceiling in each preview and invalidates stale recipes", async () => {
  const { engine, store, multiAgent, mcpHub, skills } = app.services;
  const { id: sessionId, worktreePath } = await engine.createSession("demo");
  const other = await engine.createSession("demo");
  const list = () => recipe({ sessionId, action: "list" });
  const original = (await list()).json();
  const directory = path.join(worktreePath, ".scrapyard", "agents");
  await fs.mkdir(directory, { recursive: true });
  const write = (modelRoute: string) =>
    fs.writeFile(
      path.join(directory, "coder.md"),
      `---
name: coder
role: coder
description: private-description
toolGroups: [filesystem]
toolNames: [filesystem.read_file, /private-tool]
modelRoute: ${modelRoute}
---
private-instructions
`,
    );
  await write("project-coder");
  const step = vi.spyOn(model, "step");
  const activate = vi.spyOn(skills, "activate");
  const connect = vi.spyOn(mcpHub, "catalog");
  const request = await post({ action: "preview", objective: "Run tests", sessionId });
  const report = workspaceIntegrationsSchema.parse(request.json());
  const local = report.agents.find((a) => a.name === "coder");
  expect(local).toMatchObject({
    role: "coder",
    provider: "project",
    eligible: ["filesystem.read_file"],
    selected: ["filesystem.read_file"],
  });
  expect(report.modelRoutes).toContainEqual(
    expect.objectContaining({ agent: "coder", route: "project-coder", fallback: true }),
  );
  const workflow = await board(sessionId);
  expect(workflow.json().capabilities).toContainEqual({
    name: "test",
    provider: null,
    state: "unavailable",
  });
  const book = (await list()).json();
  expect(book.roles).toContainEqual({ name: "coder", tools: local?.eligible });
  expect(book.catalog).not.toBe(original.catalog);
  expect(JSON.stringify([book, workflow.json(), report])).not.toMatch(
    /private-description|private-instructions|private-tool|coder\.md/,
  );
  for (const scope of [undefined, other.id]) {
    expect((await read(scope)).agents.find((a) => a.name === "coder")?.eligible).toContain(
      "terminal.exec",
    );
  }
  const saved = (
    await recipe({
      action: "save",
      sessionId,
      revision: book.revision,
      title: "Local",
      spec: book.current,
    })
  ).json();
  await write("project-alt");
  const next = (await list()).json();
  expect(next.catalog).not.toBe(saved.catalog);
  expect(next.revision).not.toBe(saved.revision);
  expect(
    (
      await recipe({
        action: "apply",
        sessionId,
        id: saved.items[0].id,
        revision: next.revision,
        approved: true,
      })
    ).statusCode,
  ).toBe(409);
  expect(step).not.toHaveBeenCalled();
  expect(activate).not.toHaveBeenCalled();
  expect(connect).not.toHaveBeenCalled();
  await engine.submitPlan(sessionId, createPlan());
  await engine.resolveApproval(sessionId, true, store.currentPlanSeq(sessionId));
  await multiAgent.executeReadyTasks(sessionId, { profile: "fast" });
  const coder = step.mock.calls.find(([d]) => d.role === "coder");
  expect(coder?.[0].modelRoute).toBe("project-alt");
  expect(coder?.[2].map((tool) => tool.name)).toEqual(local?.selected);
});

it("[recipes.boundary] refuses unsafe and invalid role files without revealing their contents or recording a change", async () => {
  const { engine, store } = app.services;
  const { id: sessionId, worktreePath } = await engine.createSession("demo");
  await engine.submitPlan(sessionId, createPlan());
  const [task] = store.listTasks(sessionId);
  if (!task) throw Error("Missing test task");
  const original = (await recipe({ sessionId, action: "list" })).json();
  const root = path.join(worktreePath, ".scrapyard");
  const directory = path.join(root, "agents");
  const file = path.join(directory, "coder.md");
  const outside = path.join(f.root, "outside");
  await fs.mkdir(path.join(outside, "agents"), { recursive: true });
  const target = path.join(outside, "agents", "coder.md");
  // A valid outside file would be accepted if any path component were followed.
  await fs.writeFile(
    target,
    "---\nname: coder\nrole: coder\ndescription: private-marker\ntoolGroups: [filesystem]\nmodelRoute: outside\n---\nprivate-instructions",
  );
  const before = store.listEvents(sessionId).length;
  const denied = async () => {
    for (const response of [
      await get(sessionId),
      await board(sessionId),
      await post({
        action: "set-plugin",
        name: "scrapyard-code-search",
        sessionId,
        enabled: false,
        approved: true,
      }),
      await app.inject({
        url: "/v1/workspace/workflow",
        method: "POST",
        headers,
        payload: {
          action: "gate",
          sessionId,
          taskId: task.id,
          planSeq: store.currentPlanSeq(sessionId),
          version: 0,
          attempt: 0,
          held: true,
        },
      }),
      await recipe({
        action: "save",
        title: "Unsafe",
        sessionId,
        spec: original.current,
        revision: original.revision,
      }),
    ]) {
      expect(response.statusCode).toBe(409);
      expect(response.body).not.toMatch(/private-marker|private-instructions|outside|coder\.md/);
      expect(response.body).not.toContain(f.root);
    }
    expect(store.listEvents(sessionId)).toHaveLength(before);
  };
  await fs.symlink(outside, root);
  await denied();
  await fs.unlink(root);
  await fs.mkdir(root);
  await fs.symlink(path.join(outside, "agents"), directory);
  await denied();
  await fs.unlink(directory);
  await fs.mkdir(directory);
  await fs.symlink(target, file);
  await denied();
  await fs.unlink(file);
  await fs.writeFile(file, "---\nname: [private-marker\n---\nprivate-instructions");
  await denied();
});

it("[recipes.atomic] compares project presets, preserves private memory and rolls back the entire application when recording fails", async () => {
  const { engine, store } = app.services;
  const a = await engine.createSession("demo"),
    b = await engine.createSession("demo");
  const first = await recipe({ action: "list", sessionId: a.id });
  expect(first.statusCode).toBe(200);
  const book = first.json();
  const spec = {
    ...book.current,
    disabled: ["scrapyard-code-search", "scrapyard-smart-terminal"],
    strategy: "adaptive",
    minimal: true,
    editor: "whole-file",
  };
  const saved = await recipe({
    action: "save",
    sessionId: a.id,
    revision: book.revision,
    title: "精簡實驗",
    spec,
  });
  expect(saved.statusCode).toBe(200);
  expect(saved.json().current).toEqual(book.current);
  expect(
    (
      await recipe({
        action: "save",
        sessionId: a.id,
        revision: book.revision,
        title: "舊資料",
        spec,
      })
    ).statusCode,
  ).toBe(409);
  const list = async () => (await recipe({ action: "list", sessionId: b.id })).json();
  const other = await list();
  expect(other.items[0].title).toBe("精簡實驗");
  const apply = {
    action: "apply",
    sessionId: b.id,
    revision: other.revision,
    id: other.items[0].id,
    approved: true,
  };
  store.changeContext(b.id, {
    action: "set",
    version: 0,
    profile: "compact",
    inherit: false,
    recall: true,
  });
  expect((await recipe(apply)).statusCode).toBe(409);
  apply.revision = (await list()).revision;
  store.database.exec(
    "CREATE TEMP TRIGGER fixture_abort BEFORE INSERT ON events WHEN NEW.event_type='CONTEXT_POLICY_CHANGED' BEGIN SELECT RAISE(ABORT,'fixture'); END",
  );
  expect((await recipe(apply)).statusCode).toBeGreaterThanOrEqual(400);
  expect((await list()).current.disabled).toEqual([]);
  store.database.exec("DROP TRIGGER fixture_abort");
  const result = await recipe(apply);
  expect(result.statusCode).toBe(200);
  expect(result.json().current).toEqual(spec);
  expect(store.contextPolicy(b.id)).toMatchObject({
    inherit: false,
    recall: true,
    version: 2,
    strategy: "adaptive",
  });
  expect((await read(b.id)).agents.find((a) => a.name === "coder")?.eligible).not.toContain(
    "code_search.search",
  );
  expect((await read(a.id)).agents.find((a) => a.name === "coder")?.eligible).toContain(
    "code_search.search",
  );
  await app.close();
  app = make();
  const after = await list();
  expect(after.current).toEqual(spec);
  expect(after.items).toHaveLength(1);
  expect(
    (await recipe({ ...apply, revision: after.revision, action: "delete" })).json().items,
  ).toEqual([]);
  expect((await list()).current).toEqual(spec);
  expect((await recipe({ ...apply, revision: (await list()).revision })).statusCode).toBe(409);
});
it("[recipes.scope] fails closed for other projects, unknown controls, unapproved actions and chat-only conversations", async () => {
  const { engine } = app.services;
  const { id: sessionId } = await engine.createSession("demo");
  const list = { action: "list", sessionId };
  expect(
    (await app.inject({ url: "/v1/workspace/recipes", method: "POST", payload: list })).statusCode,
  ).toBe(401);
  const book = (await recipe(list)).json();
  expect(book.current).toBeDefined();
  const save = {
    ...list,
    action: "save",
    title: "實驗1",
    revision: book.revision,
    spec: book.current,
  };
  for (const disabled of [["scrapyard-core"], ["scrapyard-code-mutate"], ["unregistered"]])
    expect((await recipe({ ...save, spec: { ...save.spec, disabled } })).statusCode).toBe(409);
  expect((await recipe({ ...save, spec: { ...save.spec, pins: [1] } })).statusCode).toBe(400);
  const record = (await recipe(save)).json().items[0];
  expect(
    (await recipe({ ...list, action: "apply", revision: book.revision, id: record.id })).statusCode,
  ).toBe(400);
  const chat = await engine.createSession();
  expect((await recipe({ ...list, sessionId: chat.id })).statusCode).toBe(409);
  const { execa } = await import("execa");
  await execa("git", [
    "clone",
    "--local",
    f.repoPath,
    path.join(f.settings.repositoryRoot, "another"),
  ]);
  const other = await engine.createSession("another");
  const remote = (await recipe({ ...list, sessionId: other.id })).json();
  expect(remote.items).toEqual([]);
  expect(
    (
      await recipe({
        action: "apply",
        approved: true,
        id: record.id,
        sessionId: other.id,
        revision: remote.revision,
      })
    ).statusCode,
  ).toBe(409);
});

it("[recipes.catalog] refuses an earlier plugin catalog even after refresh and rejects duplicate or private labels", async () => {
  const { id: sessionId } = await app.services.engine.createSession("demo");
  const list = async () => (await recipe({ action: "list", sessionId })).json();
  const book = await list();
  const save = {
    action: "save",
    sessionId,
    revision: book.revision,
    title: "small",
    spec: { ...book.current, minimal: true },
  };
  expect((await recipe({ ...save, title: "token_123" })).statusCode).toBe(409);
  const saved = (await recipe(save)).json();
  expect((await recipe({ ...save, title: "Small", revision: saved.revision })).statusCode).toBe(
    409,
  );
  const spy = vi.spyOn(app.services, "inspectPlugins");
  const previous = app.services.inspectPlugins();
  spy.mockReturnValue({
    ...previous,
    plugins: previous.plugins.map((p) => ({ ...p, version: "9.9.9" })),
  });
  const next = await list();
  expect(next.catalog).not.toEqual(saved.catalog);
  const item = { sessionId, revision: next.revision, id: saved.items[0].id, approved: true };
  expect((await recipe({ ...item, action: "apply" })).statusCode).toBe(409);
  expect((await list()).current.minimal).toBe(false);
  expect((await recipe({ ...item, action: "delete" })).statusCode).toBe(200);
});

it("[recipes.activation] limits by role and intent, records only effective descriptors and persists the rule independently of the preset", async () => {
  const { engine, integrations, pluginBus, store, agentDefinitions } = app.services;
  const { id: sessionId } = await engine.createSession("demo");
  const list = async () => (await recipe({ action: "list", sessionId })).json();
  const plugin = "scrapyard-code-search";
  const rule = { plugin, role: "coder", intent: "debug" };
  const original = await list();
  const save = (conditions: object[]) =>
    recipe({
      action: "save",
      sessionId,
      title: "除錯",
      revision: original.revision,
      spec: { ...original.current, conditions },
    });
  expect((await save([{ ...rule, plugin: "scrapyard-core" }])).statusCode).toBe(409);
  expect((await save([rule, rule])).statusCode).toBe(400);
  expect((await save([{ ...rule, intent: "any shell command" }])).statusCode).toBe(400);
  const saved = (await save([rule])).json();
  expect(saved.current.conditions).toBeUndefined();
  const control = agentDefinitions.get("coder");
  const scope = {
    sessionId,
    agentRunId: store.getOrchestratorRunId(sessionId),
    role: control.role,
    groups: control.toolGroups,
    toolNames: control.toolNames,
  };
  const before = integrations.scoped(pluginBus, scope);
  expect(before.has("code_search.search")).toBe(true);
  const request = {
    action: "apply",
    id: saved.items[0].id,
    sessionId,
    revision: saved.revision,
    approved: true,
  };
  expect((await recipe({ ...request, approved: false })).statusCode).toBe(400);
  const updated = (await recipe(request)).json();
  expect(updated.current.conditions).toEqual([rule]);
  expect(before.has("code_search.search")).toBe(false);
  const preview = async (objective: string) =>
    workspaceIntegrationsSchema.parse(
      (await post({ sessionId, action: "preview", objective })).json(),
    );
  const quiet = await preview("修改畫面");
  const decision = (book: typeof quiet, agent: string) =>
    book.assembly?.previews
      ?.find((r) => r.agent === agent)
      ?.trace.decisions.find((d) => d.plugin === plugin);
  expect(decision(quiet, "coder")).toMatchObject({ reason: "intent", tools: [] });
  expect(quiet.agents.find((a) => a.name === "coder")?.selected).not.toContain(
    "code_search.search",
  );
  const active = await preview("找出死鎖的根因");
  expect(decision(active, "coder")?.reason).toBe("selected");
  expect(decision(active, "explorer")?.reason).toBe("role");
  expect(decision(await preview("不要搜尋，找出死鎖的根因"), "coder")?.reason).toBe("negative");
  expect(active.assembly?.recent).toEqual([]);
  expect(
    (await recipe({ ...request, action: "delete", revision: updated.revision })).statusCode,
  ).toBe(200);
  expect((await list()).current.conditions).toEqual([rule]);
  const recorded: string[][] = [];
  const originalStep = model.step.bind(model);
  vi.spyOn(model, "step").mockImplementation(async (d, t, tools) => {
    if (d.role === "coder") recorded.push(tools.map((tool) => tool.name));
    return originalStep(d, t, tools);
  });
  await engine.submitPlan(sessionId, createPlan("修改畫面 private-marker"));
  await engine.resolveApproval(sessionId, true, engine.store.currentPlanSeq(sessionId));
  const run = await app.inject({
    method: "POST",
    url: "/v1/sessions/" + sessionId + "/act",
    headers,
    payload: { profile: "fast" },
  });
  expect(run.statusCode).toBe(200);
  expect(recorded.length).toBeGreaterThan(0);
  expect(recorded.flat()).not.toContain("code_search.search");
  await app.close();
  app = make();
  headers = pair();
  const recent = (await read(sessionId)).assembly?.recent?.find((r) => r.role === "coder");
  expect(recent?.trace.visible).toEqual(recorded.at(-1));
  expect(recent?.trace.decisions.find((d) => d.plugin === plugin)?.reason).toBe("intent");
  expect(JSON.stringify(recent)).not.toContain("private-marker");
});

it("[assembly.limit] filters conditions before model limits without starting a model or disclosing the prompt", async () => {
  const { id: sessionId } = await app.services.engine.createSession("demo");
  vi.spyOn(app.services.multiAgent, "toolLimit").mockReturnValue(4);
  const res = await post({
    sessionId,
    action: "preview",
    objective: "debug private-marker git history",
  });
  expect(res.body).not.toContain("private-marker");
  const body = workspaceIntegrationsSchema.parse(res.json());
  const preview = body.assembly?.previews?.find((row) => row.agent === "coder");
  expect(preview?.trace.visible).toHaveLength(4);
  expect(preview?.trace.visible).toEqual(body.agents.find((a) => a.name === "coder")?.selected);
  expect(preview?.trace.decisions.some((d) => d.reason === "limited")).toBe(true);
  expect(body.assembly?.recent).toEqual([]);
});

it("[recipes.reads] offers opt-in local history for debugging only inside the approved role, then revokes it", async () => {
  const { engine, store, integrations, pluginBus, agentDefinitions } = app.services;
  const { id: sessionId } = await engine.createSession("demo");
  const list = async () => (await recipe({ action: "list", sessionId })).json();
  const book = await list();
  const rule = {
    plugin: "scrapyard-git-workflow",
    intent: "debug",
    role: "coder",
    includeReads: true,
  };
  const save = (r: object) =>
    recipe({
      action: "save",
      sessionId,
      title: "歷史查核",
      spec: { ...book.current, conditions: [r] },
      revision: book.revision,
    });
  expect((await save({ ...rule, plugin: "scrapyard-github" })).statusCode).toBe(400);
  expect((await save({ ...rule, intent: "any" })).statusCode).toBe(400);
  const saved = (await save(rule)).json();
  const apply = {
    action: "apply",
    sessionId,
    id: saved.items[0].id,
    approved: true,
    revision: saved.revision,
  };
  expect((await recipe(apply)).statusCode).toBe(200);
  const preview = async (objective: string) => {
    const res = await post({ action: "preview", objective, sessionId });
    return workspaceIntegrationsSchema
      .parse(res.json())
      .assembly!.previews!.find((r) => r.agent === "coder")!.trace;
  };
  const active = await preview("定位競態條件");
  expect(active.visible).toContain("git.log");
  expect(active.visible).not.toContain("git.commit");
  expect((await preview("定位競態條件，請不要使用 Git")).visible).not.toContain("git.log");
  expect((await preview("搜尋代碼")).visible).not.toContain("git.log");
  const coder = agentDefinitions.get("coder");
  const scope = {
    sessionId,
    agentRunId: store.getOrchestratorRunId(sessionId),
    role: coder.role,
    groups: coder.toolGroups,
    toolNames: ["filesystem.read_file"],
  };
  const restricted = integrations.scoped(pluginBus, scope, active.signals, [
    "filesystem.read_file",
  ]);
  expect(restricted.has("git.log")).toBe(false);
  const running = integrations.scoped(pluginBus, scope, active.signals, coder.toolNames);
  expect(running.has("git.log")).toBe(true);
  expect(running.has("git.commit")).toBe(false);
  const limited = integrations.scoped(pluginBus, scope, active.signals, coder.toolNames);
  limited.recordSelection(limited.descriptors().filter((t) => t.name !== "git.log"));
  expect(limited.has("git.log")).toBe(false);
  const reset = (
    await recipe({
      action: "save",
      sessionId,
      title: "預設",
      spec: book.current,
      revision: (await list()).revision,
    })
  ).json();
  expect(
    (await recipe({ ...apply, id: reset.items[0].id, revision: reset.revision })).statusCode,
  ).toBe(200);
  expect(running.has("git.log")).toBe(false);
});

const history = (payload: object) =>
  app.inject({ method: "POST", url: "/v1/workspace/assembly", headers, payload });

it("[assembly.withdrawal] retains repeated submissions and stops calls after a mid-request revocation, even on immediate re-enable", async () => {
  const { engine, integrations, store } = app.services;
  const { id: sessionId } = await engine.createSession("demo");
  const plugin = "scrapyard-code-search";
  const search = "code_search.search";
  const fallback = model.step.bind(model);
  const visible: string[][] = [];
  const results: boolean[] = [];
  vi.spyOn(model, "step").mockImplementation(async (definition, turn, tools) => {
    if (definition.role !== "coder") return fallback(definition, turn, tools);
    visible.push(tools.map((tool) => tool.name));
    if (turn.observations.length === 1) {
      integrations.set(sessionId, "plugin", plugin, false);
      integrations.set(sessionId, "plugin", plugin, true);
    }
    if (turn.observations.length >= 2) {
      results.push(...turn.observations.map((o) => o.ok));
      return fallback(definition, turn, tools);
    }
    return {
      step: {
        type: "tool",
        call: {
          id: randomUUID(),
          name: search,
          group: "search",
          arguments: { query: "private-search-query", mode: "text" },
        },
      },
      promptTokens: 1,
      cachedTokens: 0,
      completionTokens: 1,
    };
  });
  await engine.submitPlan(sessionId, createPlan("更新 private-task"));
  await engine.resolveApproval(sessionId, true, store.currentPlanSeq(sessionId));
  const run = await app.inject({
    url: "/v1/sessions/" + sessionId + "/act",
    method: "POST",
    headers,
    payload: { profile: "fast" },
  });
  expect(run.statusCode).toBe(200);
  expect(visible).toHaveLength(3);
  expect(visible[0]).toContain(search);
  expect(visible[1]).toEqual(visible[0]);
  expect(visible[2]).not.toContain(search);
  expect(results).toEqual([true, false]);
  const response = await history({ sessionId, role: "coder" });
  expect(response.statusCode).toBe(200);
  expect(response.headers["cache-control"]).toContain("no-store");
  expect(response.body).not.toMatch(
    /private-task|private-search-query|hello.txt|arguments|systemPrompt|worktreePath/,
  );
  const page = assemblyHistorySchema.parse(response.json());
  const rounds = page.rounds.toReversed();
  expect(rounds.map((r) => r.step)).toEqual([1, 2, 3]);
  expect(new Set(rounds.map((r) => r.agentRunId)).size).toBe(1);
  expect(rounds.map((r) => r.tools.find((t) => t.name === search))).toMatchObject([
    { available: true, selected: true, submitted: true, requested: 1, started: 1, returned: 1 },
    { submitted: true, requested: 1, revoked: true, started: 0, returned: 0 },
    { selected: true, submitted: false, excluded: "revoked", requested: 0, started: 0 },
  ]);
  expect(rounds[1]?.unavailable).toBe(1);
  expect(rounds[2]?.configurationRevision).toBeGreaterThan(rounds[1]!.seq);
  expect(rounds.every((r) => r.verification === "approved")).toBe(true);
  await app.close();
  app = make();
  headers = pair();
  expect((await history({ sessionId, role: "coder" })).json()).toEqual(page);
});

it("[assembly.history] pages identical steps with phase, ceiling and recipe evidence and isolates attempts, roles and sessions", async () => {
  const { store, engine, integrations, agentDefinitions, pluginBus } = app.services;
  const { id: sessionId } = await engine.createSession("demo");
  const other = await engine.createSession("demo");
  const coder = agentDefinitions.get("coder");
  const makeScope = () => {
    const agentRunId = store.createAgentRun({ sessionId, role: "coder", modelId: "private-model" });
    const scoped = integrations.scoped(
      pluginBus,
      {
        sessionId,
        agentRunId,
        role: coder.role,
        groups: coder.toolGroups,
        toolNames: coder.toolNames,
      },
      [],
      coder.toolNames,
    );
    return { agentRunId, scoped };
  };
  const { agentRunId, scoped } = makeScope();
  const recipeEvent = store.appendEvent(
    sessionId,
    store.getOrchestratorRunId(sessionId),
    "AGENT_RECIPE_APPLIED",
    { id: randomUUID(), conditions: [] },
  );
  const phase = scoped.descriptors().filter((d) => d.name !== "apply_patch");
  const submit = (limit: number, step: number) =>
    scoped.recordSelection(phase.slice(0, limit), { phase, step, limit, routed: coder.toolNames });
  submit(2, 1);
  const parallel = makeScope();
  parallel.scoped.recordSelection(phase.slice(0, 1));
  store.appendEvent(sessionId, parallel.agentRunId, "PLUGIN_TOOL_SUCCEEDED", {
    tool: phase[0]!.name,
  });
  store.appendEvent(sessionId, agentRunId, "KERNEL_FAILURE", {
    kind: "tool-error",
    tool: phase[0]!.name,
  });
  store.appendEvent(sessionId, agentRunId, "TOOL_RESULT", {
    tool: phase[0]!.name,
    private: "secret",
  });
  submit(1, 1);
  for (let i = 2; i <= assemblyPageSize; i++) submit(1, i);
  store.finishAgentRun(agentRunId, { status: "completed", wallTimeMs: 2 });
  expect((await history({ sessionId, before: 0 })).statusCode).toBe(400);
  expect((await history({ sessionId, tool: "unsafe" })).statusCode).toBe(400);
  expect(
    (await app.inject({ method: "POST", url: "/v1/workspace/assembly", payload: { sessionId } }))
      .statusCode,
  ).toBe(401);
  expect((await history({ sessionId: other.id })).json().rounds).toEqual([]);
  expect((await history({ sessionId, role: "verifier" })).json().rounds).toEqual([]);
  const first = assemblyHistorySchema.parse((await history({ sessionId })).json());
  expect(first.rounds).toHaveLength(assemblyPageSize);
  const latest = first.rounds[0]!;
  expect(latest).toMatchObject({
    step: assemblyPageSize,
    status: "completed",
    verification: "unknown",
    limit: 1,
    recipeRevision: recipeEvent.seq,
  });
  expect(latest.tools.find((t) => t.name === phase[1]!.name)).toMatchObject({
    selected: true,
    submitted: false,
    excluded: "limited",
  });
  expect(latest.tools.find((t) => t.name === "apply_patch")?.excluded).toBe("phase");
  const next = assemblyHistorySchema.parse(
    (await history({ sessionId, before: first.before })).json(),
  );
  expect(next.before).toBeNull();
  expect(next.rounds.map((r) => r.agentRunId)).toEqual([parallel.agentRunId, agentRunId]);
  expect(next.rounds[1]?.tools.find((t) => t.name === phase[0]!.name)).toMatchObject({
    returned: 0,
    failed: 1,
  });
  expect(next.rounds[1]?.tools.find((t) => t.name === phase[1]!.name)?.submitted).toBe(true);
  expect(JSON.stringify(first)).not.toContain("private-model");
});
