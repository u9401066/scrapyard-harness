// SPDX-License-Identifier: Apache-2.0
import type { AgentPluginRegistry, PluginBus } from "@scrapyard/plugins";
import type { AgentDefinition, PluginInspection } from "@scrapyard/protocol";
import type { AgentDefinitionRegistry } from "../agents/definitions.js";
import { ToolRouter } from "../agents/tool-router.js";

type Flags = { githubEnabled: boolean; hasMcpServers: boolean };
function roles(value: readonly string[] | undefined) {
  return value === undefined ? "*" : [...new Set(value)].sort().join(",");
}

// Compute from the same registry, definitions and role filter used by the scheduler.
// Omit project overrides for the global catalog. Inspection never grants execution.
export function inspectPlugins(
  registry: AgentPluginRegistry,
  bus: PluginBus,
  definitions: AgentDefinitionRegistry,
  flags: Flags,
  objective = "",
  project: readonly AgentDefinition[] = [],
): PluginInspection {
  const loaded = registry.list();
  const plugins = loaded.map((p) => ({
    name: p.manifest.name,
    version: p.manifest.version ?? null,
    skills: p.skills.length,
    mcp: p.mcpServers.length,
  }));
  const registered = new Map(bus.list().map((t) => [t.name, t]));
  const claims = new Map<string, string[]>();
  const issues: PluginInspection["issues"] = [];
  for (const p of loaded) {
    const owner = p.manifest.name;
    for (const tool of p.harnessExtension?.tools ?? []) {
      const target = tool.name;
      const owners = claims.get(target) ?? [];
      owners.push(owner);
      claims.set(target, owners);
      if (owners.length > 1) issues.push({ code: "duplicate-tool-declaration", target, owner });
      const impl = registered.get(target);
      if (!impl) issues.push({ code: "missing-runtime-tool", target, owner });
      else if (
        impl.group !== tool.group ||
        impl.readOnly !== tool.readOnly ||
        impl.implementation !== tool.implementation ||
        roles(impl.roles) !== roles(tool.roles)
      )
        issues.push({ code: "runtime-tool-mismatch", target, owner });
    }
  }
  const names = new Set([...registered.keys(), ...claims.keys()]);
  const tools = [...names].sort().map((name) => {
    const impl = registered.get(name),
      owners = claims.get(name) ?? [];
    if (!owners.length) issues.push({ code: "undeclared-runtime-tool", target: name, owner: null });
    return {
      name,
      owners,
      registered: !!impl,
      group: impl?.group ?? null,
      readOnly: impl?.readOnly ?? null,
    };
  });
  const router = new ToolRouter();
  const agents = definitions.list(project).map((d) => {
    const provider = project.includes(d) ? "project" : definitions.providerFor(d.name);
    const scope = {
      sessionId: "preview",
      agentRunId: "preview",
      role: d.role,
      groups: d.toolGroups,
      toolNames: d.toolNames,
    };
    const allowed = bus.scoped(scope);
    const route = router.routeDeterministic({
      ...flags,
      definition: d,
      objective,
      taskTitle: objective,
    });
    const blocked: PluginInspection["agents"][number]["blocked"] = [];
    for (const name of d.toolNames) {
      if (allowed.has(name)) continue;
      const impl = registered.get(name);
      const reason = !impl ? "missing" : !d.toolGroups.includes(impl.group) ? "group" : "role";
      blocked.push({ name, reason });
      issues.push({ code: "agent-tool-" + reason, target: d.name + "/" + name, owner: null });
    }
    return {
      name: d.name,
      ...(provider ? { provider } : {}),
      role: d.role,
      eligible: allowed.list().map((t) => t.name),
      selected: bus
        .scoped({ ...scope, toolNames: route.toolNames })
        .list()
        .map((t) => t.name),
      blocked,
    };
  });
  return { plugins, tools, agents, issues };
}
