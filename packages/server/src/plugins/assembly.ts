// SPDX-License-Identifier: Apache-2.0
import type { AgentPluginRegistry } from "@scrapyard/plugins";
import {
  type Assembly,
  type AssemblyHistory,
  type AssemblyQuery,
  type AssemblyRound,
  activationTraceSchema,
  assemblyExclusionSchema,
  assemblyHistorySchema,
  assemblyPageSize,
  assemblySchema,
} from "@scrapyard/protocol";
import { z } from "zod";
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

const selection = z.object({
  trace: activationTraceSchema,
  step: z.int().positive().optional(),
  limit: z.int().positive().nullable().optional(),
  tools: z
    .array(
      z.object({
        name: z.string(),
        selected: z.boolean(),
        excluded: assemblyExclusionSchema.optional(),
      }),
    )
    .optional(),
});

// The next submission for this run closes the accounting interval. Parallel
// candidates, other conversations and retries in one step cannot share calls.
export function assemblyHistory(
  store: EventStore,
  registered: ReadonlySet<string>,
  { sessionId, role, before }: AssemblyQuery,
): AssemblyHistory {
  store.getConversation(sessionId);
  const db = store.database;
  const rows = db
    .prepare(`SELECT e.seq,e.session_seq,e.payload_json,e.agent_run_id,r.role,r.status,
   (SELECT n.session_seq FROM events n WHERE n.session_id=e.session_id
    AND n.event_type='PLUGIN_ROUTE_EVALUATED' AND n.agent_run_id=e.agent_run_id
    AND n.session_seq>e.session_seq ORDER BY n.session_seq LIMIT 1) AS until_seq,
   (SELECT x.seq FROM events x WHERE x.session_id=e.session_id AND x.session_seq<e.session_seq
    AND x.event_type='AGENT_RECIPE_APPLIED' ORDER BY x.session_seq DESC LIMIT 1) AS recipe,
   (SELECT x.seq FROM events x WHERE x.session_id=e.session_id AND x.session_seq<e.session_seq
    AND x.event_type IN ('AGENT_RECIPE_APPLIED','CONTEXT_POLICY_CHANGED','INTEGRATION_ACCESS_CHANGED','WORK_AGENT_COMPOSED')
    ORDER BY x.session_seq DESC LIMIT 1) AS config,
   (SELECT CASE WHEN json_type(v.payload_json,'$.ok')='true' THEN 'approved'
      WHEN json_type(v.payload_json,'$.ok')='false' THEN 'rejected' END
    FROM events v WHERE v.session_id=e.session_id AND v.agent_run_id=e.agent_run_id
    AND v.event_type='SUBAGENT_RESULT' AND json_extract(v.payload_json,'$.role')=r.role
    AND COALESCE(json_extract(v.payload_json,'$.staleGoal'),0)=0
    AND ((r.role='coder' AND json_type(v.payload_json,'$.verification')='text')
      OR (r.role='verifier' AND json_type(v.payload_json,'$.reason')='text'))
    ORDER BY v.session_seq DESC LIMIT 1) AS verification
   FROM events e JOIN agent_runs r ON r.id=e.agent_run_id AND r.session_id=e.session_id
   WHERE e.session_id=? AND e.event_type='PLUGIN_ROUTE_EVALUATED'
     AND e.seq<? AND (? IS NULL OR r.role=?)
   ORDER BY e.session_seq DESC LIMIT ?`)
    .all(
      sessionId,
      before ?? Number.MAX_SAFE_INTEGER,
      role ?? null,
      role ?? null,
      assemblyPageSize + 1,
    );
  const events = db.prepare(`SELECT event_type, json_extract(payload_json,'$.tool') tool,
    json_extract(payload_json,'$.kind') kind,
    CASE WHEN event_type='PLUGIN_TOOL_REQUESTED' THEN json_extract(payload_json,'$.calls') END calls
    FROM events WHERE session_id=? AND agent_run_id=? AND session_seq>? AND session_seq<?
    AND event_type IN ('PLUGIN_TOOL_REQUESTED','PLUGIN_TOOL_STARTED','PLUGIN_TOOL_SUCCEEDED','KERNEL_FAILURE')`);
  const rounds = rows.slice(0, assemblyPageSize).map((row) => {
    const snapshot = selection.parse(JSON.parse(String(row.payload_json)));
    const submitted = new Set(snapshot.trace.visible);
    const tools = new Map<string, AssemblyRound["tools"][number]>();
    // Pre-history snapshots were deduplicated, so attributing multiple steps'
    // outcomes to one such event would invent a round.
    const recorded =
      snapshot.tools ??
      snapshot.trace.visible.map((name) => ({ name, selected: true, excluded: undefined }));
    for (const { name, selected, excluded } of recorded) {
      if (!registered.has(name)) continue;
      tools.set(name, {
        name,
        available: true,
        selected,
        submitted: submitted.has(name),
        ...(excluded ? { excluded } : {}),
        requested: 0,
        started: 0,
        returned: 0,
        failed: 0,
        blocked: 0,
      });
    }
    let unavailable = 0;
    if (snapshot.step) {
      for (const item of events.all(
        sessionId,
        String(row.agent_run_id),
        Number(row.session_seq),
        row.until_seq ?? Number.MAX_SAFE_INTEGER,
      )) {
        if (item.calls) {
          for (const call of JSON.parse(String(item.calls))) {
            const tool = tools.get(call.tool);
            if (!tool) continue;
            tool.requested++;
            if (call.revoked === true) tool.revoked = true;
          }
          continue;
        }
        if (item.kind === "unavailable") unavailable++;
        const tool = tools.get(String(item.tool));
        if (!tool?.submitted) continue;
        if (item.event_type === "PLUGIN_TOOL_STARTED") tool.started++;
        if (item.event_type === "PLUGIN_TOOL_SUCCEEDED") tool.returned++;
        if (item.kind === "tool-error") tool.failed++;
        if (item.kind === "repeat-blocked") tool.blocked++;
      }
    }
    return {
      seq: row.seq,
      agentRunId: row.agent_run_id,
      role: row.role,
      step: snapshot.step ?? null,
      recipeRevision: row.recipe,
      configurationRevision: row.config,
      limit: snapshot.limit ?? null,
      status: row.status,
      verification: row.verification ?? "unknown",
      unavailable,
      tools: [...tools.values()],
    };
  });
  return assemblyHistorySchema.parse({
    sessionId,
    rounds,
    before: rows.length > assemblyPageSize ? rounds.at(-1)?.seq : null,
  });
}
