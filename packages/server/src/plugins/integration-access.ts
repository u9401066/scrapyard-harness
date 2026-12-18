// SPDX-License-Identifier: Apache-2.0
import type { ToolExecutor } from "@scrapyard/kernel";
import type { PluginBus, ToolScope } from "@scrapyard/plugins";
import type {
  ActivationIntent,
  ActivationRule,
  ActivationTrace,
  AgentRole,
  PluginInspection,
} from "@scrapyard/protocol";
import { z } from "zod";
import { WorkflowConflictError } from "../errors.js";
import type { AgentToolDescriptor } from "../model/types.js";
import type { EventStore } from "../store/event-store.js";

type Signals = ActivationTrace["signals"];
export type ScopeAgentTools = (
  scope: ToolScope,
  signals?: Signals,
  eligible?: readonly string[],
) => ToolExecutor & {
  recordSelection(tools: readonly AgentToolDescriptor[]): AgentToolDescriptor[];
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
const localReads = new Set([
  "code_search.search",
  "code_search.repo_map",
  "code_search.read_symbol",
  "code_search.symbol_nav",
  "git.log",
  "git.show",
  "git.blame",
  "git.branch_diff",
]);
const ownIntent: Record<string, ActivationIntent> = {
  "scrapyard-code-search": "search",
  "scrapyard-git-workflow": "git",
  "scrapyard-github": "github",
  "scrapyard-goal-mode": "goals",
  "scrapyard-reasoning-assist": "debug",
  "scrapyard-smart-terminal": "terminal",
};

function exclusion(name: string, role: AgentRole, signals: Signals, rule?: ActivationRule) {
  if (signals.some((s) => s.negative && ownIntent[name] === s.intent)) return "negative";
  if (rule && rule.role !== "any" && rule.role !== role) return "role";
  if (
    rule &&
    rule.intent !== "any" &&
    !signals.some((s) => s.intent === rule.intent && !s.negative)
  )
    return "intent";
  return undefined;
}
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
  private readonly reads = new Set<string>();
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
      if (tool.readOnly && localReads.has(tool.name)) this.reads.add(tool.name);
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
  // The role remains the outer bound. Opt-in additions are fixed local read tools only.
  candidates(
    sessionId: string | undefined,
    role: AgentRole,
    signals: Signals,
    base: readonly string[],
    eligible: readonly string[],
    minimal: boolean,
  ) {
    if (!sessionId || minimal) return [...base];
    const selected = new Set(base);
    for (const rule of this.store.activationRules(sessionId)) {
      if (!rule.includeReads || exclusion(rule.plugin, role, signals, rule)) continue;
      for (const name of this.plugins.get(rule.plugin) ?? [])
        if (this.reads.has(name) && eligible.includes(name)) selected.add(name);
    }
    return eligible.filter((t) => selected.has(t));
  }
  evaluate(
    sessionId: string | undefined,
    role: AgentRole,
    signals: Signals,
    candidates: readonly string[],
    offered: readonly string[],
    minimal: boolean,
  ) {
    const disabled = this.state(sessionId);
    const rules = sessionId ? this.store.activationRules(sessionId) : [];
    const denied = new Set(disabled.tools);
    const decisions: ActivationTrace["decisions"] = [];
    for (const [plugin, tools] of this.plugins) {
      const rule = rules.find((r) => r.plugin === plugin);
      const blocked = exclusion(plugin, role, signals, rule);
      if (blocked) for (const name of tools) denied.add(name);
      const selected = offered.filter((t) => tools.includes(t) && !denied.has(t));
      const reason = disabled.plugin.has(plugin)
        ? "disabled"
        : (blocked ??
          (selected.length
            ? "selected"
            : tools.some((t) => candidates.includes(t))
              ? minimal
                ? "minimal"
                : "limited"
              : "idle"));
      decisions.push({ plugin, reason, tools: selected, ...(rule ? { rule } : {}) });
    }
    return {
      denied,
      trace: { signals, decisions, visible: offered.filter((t) => !denied.has(t)) },
    };
  }
  // Both the main scheduler and independent goal verifiers receive this
  // restricted interface. Re-check before execution if a tool was revoked
  // while the model was still producing a response.
  scoped(
    bus: PluginBus,
    scope: ToolScope,
    signals: Signals = [],
    eligible?: readonly string[],
  ): ReturnType<ScopeAgentTools> {
    const { sessionId, role } = scope;
    const base = scope.toolNames;
    const minimal = !!this.store.contextPolicy(sessionId).minimal;
    const permitted =
      eligible && base
        ? bus
            .scoped({ ...scope, toolNames: eligible })
            .list()
            .map((t) => t.name)
        : undefined;
    const candidates = () =>
      permitted && base
        ? this.candidates(sessionId, role, signals, base, permitted, minimal)
        : base;
    const initial = candidates();
    const scoped = bus.scoped(initial ? { ...scope, toolNames: initial } : scope);
    const evaluate = (offered: string[] = []) =>
      this.evaluate(sessionId, role, signals, initial ?? [], offered, minimal);
    const restricted = evaluate().denied;
    let visible: Set<string> | undefined;
    // Never add to the original scope. Re-check revocation and withdrawn opt-ins.
    const denied = () => {
      for (const name of evaluate().denied) restricted.add(name);
      if (initial && permitted) {
        const current = new Set(candidates());
        for (const name of initial) if (!current.has(name)) restricted.add(name);
      }
      return restricted;
    };
    const allowed = (name: string) =>
      (!visible || visible.has(name)) && scoped.has(name) && !denied().has(name);
    let previous = "";
    const routed = scoped.list().map((tool) => ({
      name: tool.name,
      group: tool.group,
      description: tool.description,
      readOnly: tool.readOnly,
      ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
    }));
    return {
      recordSelection: (offered) => {
        const disabled = denied();
        const selected = offered.filter((t) => scoped.has(t.name) && !disabled.has(t.name));
        visible = new Set(selected.map((t) => t.name));
        const { trace } = evaluate([...visible]);
        const key = JSON.stringify(trace);
        if (previous !== key) {
          this.store.appendEvent(scope.sessionId, scope.agentRunId, "PLUGIN_ROUTE_EVALUATED", {
            role: scope.role,
            trace,
          });
          previous = key;
        }
        return selected;
      },
      descriptors() {
        const disabled = denied();
        return disabled.size ? routed.filter((tool) => !disabled.has(tool.name)) : routed;
      },
      has: allowed,
      isReadOnly: (name) => allowed(name) && scoped.isReadOnly(name),
      execute: async (call, turn) => {
        if (!allowed(call.name)) throw new Error("Tool disabled in this session");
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
