// SPDX-License-Identifier: Apache-2.0
import type { AgentPluginRegistry } from "@scrapyard/plugins";
import { type Assembly, activationTraceSchema, assemblySchema } from "@scrapyard/protocol";
import type { EventStore } from "../store/event-store.js";

// Only fixed classifications and public identifiers may cross this boundary.
// A declaration says nothing about execution rights or live model performance.
export function inspectAssembly(
  registry: AgentPluginRegistry,
  store: EventStore,
  publicNames: ReadonlySet<string>,
  registered: ReadonlySet<string>,
  id?: string,
): Assembly {
  const blocks: Assembly["blocks"] = [];
  for (const plugin of registry.list()) {
    const name = plugin.manifest.name;
    if (!publicNames.has(name)) continue;
    const ext = plugin.harnessExtension;
    const interfaces: Assembly["blocks"][number]["interfaces"] = [];
    if (ext?.messageCodec) interfaces.push("codec");
    if (ext?.contextManagement) interfaces.push("context");
    if (ext?.agents.length) interfaces.push("agent");
    if (ext?.prompts.length) interfaces.push("prompt");
    if (ext?.lspProviders.length) interfaces.push("lsp");
    if (ext?.reviewProviders.length) interfaces.push("review");
    if (ext?.mergeProviders.length) interfaces.push("merge");
    if (ext?.tools.length) interfaces.push("tool");
    if (plugin.skills.length) interfaces.push("skill");
    if (plugin.mcpServers.length) interfaces.push("mcp");
    blocks.push({
      name,
      layer: ext?.assembly?.layer ?? "extension",
      maturity: ext?.assembly?.maturity ?? "unknown",
      interfaces,
    });
  }
  if (!id)
    return { blocks, attempts: [], strategies: [], recovered: 0, failures: 0, minimal: false };
  const db = store.database;
  // Exclude generic TOOL_RESULT events. A single execution may produce several.
  const attempts = db
    .prepare(`SELECT r.role, json_extract(e.payload_json,'$.tool') AS tool,
 COUNT(*) FILTER(WHERE event_type='PLUGIN_TOOL_SUCCEEDED') AS returned,
 COUNT(*) FILTER(WHERE event_type='KERNEL_FAILURE' AND json_extract(e.payload_json,'$.kind')='tool-error') AS failed,
 COUNT(*) FILTER(WHERE event_type='KERNEL_FAILURE' AND json_extract(e.payload_json,'$.kind')='repeat-blocked') AS blocked
 FROM events e JOIN agent_runs r ON r.id=e.agent_run_id AND r.session_id=e.session_id
 WHERE e.session_id=? AND event_type IN ('PLUGIN_TOOL_SUCCEEDED','KERNEL_FAILURE')
 GROUP BY r.role,tool HAVING returned+failed+blocked>0 ORDER BY r.role,tool`)
    .all(id)
    .filter((row) => registered.has(String(row.tool)));
  const totals = db
    .prepare(`SELECT COUNT(*) FILTER(WHERE event_type='AGENT_RECOVERED') recovered,
 COUNT(*) FILTER(WHERE event_type='KERNEL_FAILURE') failures FROM events
 WHERE session_id=? AND event_type IN ('AGENT_RECOVERED','KERNEL_FAILURE')`)
    .get(id);
  const strategies = db
    .prepare(`WITH steps AS (
 SELECT r.role, json_extract(e.payload_json,'$.contextMeter.strategy') strategy,
 json_extract(e.payload_json,'$.contextMeter.actual') actual,
 json_extract(e.payload_json,'$.contextMeter.cached') hit
 FROM events e JOIN agent_runs r ON r.id=e.agent_run_id AND r.session_id=e.session_id
 WHERE e.session_id=? AND e.event_type='LEASE_RENEWED')
 SELECT role,strategy,COUNT(*) steps,COUNT(*) FILTER(WHERE hit IS NOT NULL AND actual>0) measured,
 SUM(CASE WHEN hit IS NOT NULL AND actual>0 THEN actual ELSE 0 END) input,
 SUM(CASE WHEN hit IS NOT NULL AND actual>0 THEN hit ELSE 0 END) cached
 FROM steps WHERE strategy IN ('sliding','brief','batch','adaptive')
 GROUP BY role,strategy ORDER BY role,strategy`)
    .all(id);
  const recent = db
    .prepare(`SELECT role,seq,payload_json FROM (
   SELECT r.role,e.seq,e.payload_json,ROW_NUMBER() OVER(PARTITION BY r.role ORDER BY e.seq DESC) pos
   FROM events e JOIN agent_runs r ON r.id=e.agent_run_id AND r.session_id=e.session_id
   WHERE e.session_id=? AND e.event_type='PLUGIN_ROUTE_EVALUATED'
   ) WHERE pos=1 ORDER BY seq DESC`)
    .all(id)
    .map((row) => {
      const trace = activationTraceSchema.parse(JSON.parse(String(row.payload_json)).trace);
      return {
        role: row.role,
        seq: row.seq,
        trace: {
          ...trace,
          visible: trace.visible.filter((name) => registered.has(name)),
          decisions: trace.decisions
            .filter((d) => publicNames.has(d.plugin))
            .map((d) => ({ ...d, tools: d.tools.filter((t) => registered.has(t)) })),
        },
      };
    });
  return assemblySchema.parse({
    recent,
    blocks,
    attempts,
    strategies,
    ...totals,
    minimal: store.contextPolicy(id).minimal ?? false,
  });
}
