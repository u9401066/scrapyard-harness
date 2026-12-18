// SPDX-License-Identifier: Apache-2.0
import type { ToolExecutor } from "@scrapyard/kernel";
import type { PluginBus, ToolScope } from "@scrapyard/plugins";
import type { PluginInspection } from "@scrapyard/protocol";
import { z } from "zod";
import { WorkflowConflictError } from "../errors.js";
import type { AgentToolDescriptor } from "../model/types.js";
import type { EventStore } from "../store/event-store.js";

export type ScopeAgentTools = (scope: ToolScope) => ToolExecutor & {
  descriptors(): AgentToolDescriptor[];
};

// Only user-selectable model tools. Mandatory mutation, verification, hygiene,
// hooks and the agent message codec do not participate in this list.
const optionalPlugins = new Set([
  "scrapyard-code-search",
  "scrapyard-git-workflow",
  "scrapyard-github",
  "scrapyard-goal-mode",
  "scrapyard-reasoning-assist",
  "scrapyard-smart-terminal",
]);
const change = z.strictObject({
  kind: z.enum(["plugin", "mcp"]),
  name: z.string(),
  enabled: z.boolean(),
});
export function integrationOptOuts(store: EventStore, sessionId?: string) {
  const plugin = new Set<string>(),
    mcp = new Set<string>();
  if (sessionId) {
    const rows = store.database
      .prepare(
        "SELECT payload_json FROM events WHERE session_id=? AND event_type='INTEGRATION_ACCESS_CHANGED' ORDER BY session_seq",
      )
      .all(sessionId);
    for (const row of rows) {
      const item = change.parse(JSON.parse(String(row.payload_json)));
      const denied = item.kind === "plugin" ? plugin : mcp;
      if (item.enabled) denied.delete(item.name);
      else denied.add(item.name);
    }
  }
  return { plugin, mcp };
}
export class IntegrationAccess {
  private readonly plugins = new Map<string, string[]>();
  constructor(
    private readonly store: EventStore,
    report: PluginInspection,
    private readonly servers: readonly string[],
  ) {
    for (const tool of report.tools) {
      const [name] = tool.owners;
      if (!tool.registered || tool.owners.length !== 1 || !name || !optionalPlugins.has(name))
        continue;
      if (report.issues.some((issue) => issue.target === tool.name)) continue;
      const owned = this.plugins.get(name) ?? [];
      owned.push(tool.name);
      this.plugins.set(name, owned);
    }
  }
  // Read the immutable event log by type. Never truncate the projection at a
  // transcript page boundary, even for sessions that outlive a server restart.
  state(sessionId?: string) {
    const { plugin, mcp } = integrationOptOuts(this.store, sessionId);
    const tools = new Set<string>();
    for (const name of plugin) for (const tool of this.plugins.get(name) ?? []) tools.add(tool);
    if (this.servers.length && this.servers.every((id) => mcp.has(id))) {
      tools.add("mcp.call");
      tools.add("mcp.search_tools");
    }
    return { plugin, mcp, tools };
  }
  // Both the main scheduler and independent goal verifiers receive this
  // restricted interface. Re-check before execution if a tool was revoked
  // while the model was still producing a response.
  scoped(bus: PluginBus, scope: ToolScope): ReturnType<ScopeAgentTools> {
    const scoped = bus.scoped(scope);
    const denied = () => this.state(scope.sessionId).tools;
    const routed = scoped.list().map((tool) => ({
      name: tool.name,
      group: tool.group,
      description: tool.description,
      readOnly: tool.readOnly,
      ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
    }));
    return {
      descriptors() {
        const disabled = denied();
        return disabled.size ? routed.filter((tool) => !disabled.has(tool.name)) : routed;
      },
      has: (name) => scoped.has(name) && !denied().has(name),
      isReadOnly: (name) => scoped.isReadOnly(name) && !denied().has(name),
      execute: async (call, turn) => {
        if (denied().has(call.name)) throw new Error("Tool disabled in this session");
        return scoped.execute(call, turn);
      },
    };
  }
  controls(disabled: ReadonlySet<string>) {
    return [...this.plugins]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, tools]) => ({ name, enabled: !disabled.has(name), tools: [...tools] }));
  }
  set(sessionId: string, kind: "plugin" | "mcp", name: string, enabled: boolean) {
    if (kind === "plugin" ? !this.plugins.has(name) : !this.servers.includes(name))
      throw new WorkflowConflictError("此項目不支援在對話中切換。");
    const session = this.store.getSession(sessionId);
    if (session.status === "COMPLETED")
      throw new WorkflowConflictError("已完成的對話無法修改外掛設定。");
    if (this.state(sessionId)[kind].has(name) === !enabled) return;
    this.store.appendEvent(
      sessionId,
      this.store.getOrchestratorRunId(sessionId),
      "INTEGRATION_ACCESS_CHANGED",
      { kind, name, enabled },
      { sourceClient: "WEB", expectedVersion: session.version },
    );
  }
}
