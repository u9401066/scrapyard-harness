// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToolRouter } from "../src/agents/tool-router.js";
import { createApp } from "../src/http/app.js";
import { McpHub } from "../src/mcp/hub.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
let model: FakeAgentModel;
beforeEach(async () => {
  fixture = await fixtureWorkspace();
  model = new FakeAgentModel();
  app = createApp(fixture.settings, new FakePlanningModel(), model);
});
afterEach(async () => {
  await app.close();
  await fixture.cleanup();
});

it("[plugins.scope] routes Explorer to MCP search only and keeps the specialist read-only", async () => {
  const { pluginBus, agentDefinitions, agentPlugins } = app.services;
  const d = agentDefinitions.get("explorer");
  const route = await new ToolRouter().route({
    definition: d,
    objective: "用 MCP 搜尋工具",
    taskTitle: "查詢目錄",
    githubEnabled: false,
    hasMcpServers: true,
  });
  const common = { sessionId: "audit", agentRunId: "audit" };
  const scoped = pluginBus.scoped({
    ...common,
    role: d.role,
    groups: d.toolGroups,
    toolNames: route.toolNames,
  });
  expect(scoped.isReadOnly("mcp.search_tools")).toBe(true);
  expect(scoped.has("mcp.call")).toBe(false);
  await expect(
    scoped.execute(
      { id: "fixture", name: "mcp.call", group: "mcp", arguments: {} },
      { ...common, objective: "check", systemPrompt: "", observations: [], artifacts: {} },
    ),
  ).rejects.toThrow("outside the scoped toolset");
  expect(pluginBus.scoped({ ...common, role: "explorer", groups: ["mcp"] }).has("mcp.call")).toBe(
    false,
  );
  const s = agentDefinitions.get("security-verifier");
  const tools = pluginBus
    .scoped({ ...common, role: s.role, groups: s.toolGroups, toolNames: s.toolNames })
    .list();
  expect(tools).toHaveLength(s.toolNames.length);
  expect(tools.every((t) => t.readOnly && t.group !== "shell")).toBe(true);
  expect(agentPlugins.diagnostics()).toEqual([]);
});
it("[mcp.filtered] constrains discovery, ranking and invocation to the same server allowlist", async () => {
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  const allowed = "scrapyard_list_plugins",
    denied = "scrapyard_list_skills";
  const hub = new McpHub(JSON.stringify([{ name: "self", url: url + "/mcp", tools: [allowed] }]));
  try {
    const catalog = await hub.catalog();
    expect(catalog[0]?.tools.map((t) => t.name)).toEqual([allowed]);
    const search = await hub.searchTools({ query: denied });
    expect(search.totalIndexed).toBe(1);
    expect(JSON.stringify(search)).not.toContain('"name":"' + denied + '"');
    const scope = {
      sessionId: "test",
      agentRunId: "test",
      role: "coder",
      groups: ["mcp"],
    } as const;
    await expect(hub.call("mcp", denied, { server: "self" }, scope)).rejects.toThrow(
      "not allowlisted",
    );
    expect((await hub.searchTools({ query: allowed })).matches[0]?.name).toBe(allowed);
  } finally {
    await hub.close();
  }
});
it("[plugins.verify] rejects the whole batch before checkpoint or dispatch when the selected verifier is absent or has a different role", async () => {
  const step = vi.spyOn(model, "step");
  const { store, backend, engine } = app.services;
  for (const verifierAgent of ["missing-verifier", "explorer"]) {
    const { id } = await engine.createSession("demo");
    const route = "/v1/sessions/" + id + "/goals";
    const payload = {
      goals: [
        { title: "Valid sibling", verifierAgent: "test-verifier" },
        { title: "Requires specialist", verifierAgent },
      ],
    };
    expect((await app.inject({ method: "POST", url: route, payload })).statusCode).toBe(201);
    const checkpoint = vi.spyOn(backend, "createCheckpoint");
    const res = await app.inject({ method: "POST", url: route + "/verify", payload: {} });
    expect(res.statusCode).toBe(409);
    expect(checkpoint).not.toHaveBeenCalled();
    checkpoint.mockRestore();
    expect(step).not.toHaveBeenCalled();
    expect(store.listEvents(id).at(-1)).toMatchObject({
      eventType: "GOAL_VERIFICATION_BLOCKED",
      payload: { verifierAgent },
    });
    expect(store.listGoals(id).every((goal) => goal.status === "ACTIVE")).toBe(true);
  }
});

it("[plugins.audit] identifies undeclared, missing, duplicate, role and agent drift without granting tools", async () => {
  const initial = app.services.inspectPlugins("用 MCP 搜尋工具");
  expect(initial.issues).toEqual([]);
  expect(initial.tools).toHaveLength(36);
  expect(initial.tools.every((t) => t.owners.length === 1 && t.registered)).toBe(true);
  const response = await app.inject({ url: "/v1/plugins/capabilities" });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual(app.services.inspectPlugins());
  expect(response.body).not.toContain(fixture.root);
  expect(response.body).not.toContain(process.cwd());
  const core = app.services.agentPlugins.get("scrapyard-core")!.harnessExtension!;
  const search = core.tools.find((t) => t.name === "mcp.search_tools")!;
  core.tools.splice(core.tools.indexOf(search), 1);
  const call = core.tools.find((t) => t.name === "mcp.call")!;
  core.tools.push({ ...call }, { ...call, name: "no.runtime" });
  call.roles = ["verifier"];
  const def = app.services.agentDefinitions.get("explorer");
  def.toolGroups = def.toolGroups.filter((g) => g !== "mcp");
  const after = app.services.inspectPlugins("用 MCP 搜尋工具");
  expect(after.issues.map((i) => i.code)).toEqual(
    expect.arrayContaining([
      "undeclared-runtime-tool",
      "missing-runtime-tool",
      "duplicate-tool-declaration",
      "runtime-tool-mismatch",
      "agent-tool-group",
    ]),
  );
  const explorer = after.agents.find((a) => a.name === "explorer")!;
  expect(explorer.blocked).toContainEqual({ name: "mcp.search_tools", reason: "group" });
  expect(explorer.selected).not.toContain("mcp.search_tools");
  expect(after.agents.find((a) => a.name === "verifier")!.eligible).not.toContain("mcp.call");
});
