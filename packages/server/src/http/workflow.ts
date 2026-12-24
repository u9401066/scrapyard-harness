// SPDX-License-Identifier: Apache-2.0
import { type WorkflowBoard, type WorkflowRequest, workflowBoardSchema } from "@scrapyard/protocol";
import { minimalTool } from "../agents/tool-router.js";
import { WorkflowConflictError } from "../errors.js";
import type { Services } from "../services.js";
import { projectRoot } from "./integration-guard.js";

// Preview the configured Coder ceiling only. Do not start processes, activate skills or probe networks.
export async function readiness(services: Services, sessionId: string) {
  const dir = projectRoot(services.store.getConversation(sessionId), services.backend.worktreeRoot);
  if (!dir) throw new WorkflowConflictError("請先加入專案。");
  const definitions = await services.agentDefinitions.loadProjectDefinitions(dir);
  const disabled = services.integrations.state(sessionId);
  const minimal = services.store.contextPolicy(sessionId).minimal;
  const report = services.inspectPlugins(undefined, definitions);
  const tools = new Set(
    report.agents
      .find((a) => a.role === "coder")
      ?.eligible.filter((t) => !disabled.tools.has(t) && (!minimal || minimalTool(t))),
  );
  const servers = services.mcpHub.overview(disabled.mcp).filter((s) => s.enabled);
  const mcp = {
    enabled: servers.length,
    failed: servers.filter((s) => s.status === "failed" || s.status === "unsupported").length,
    connected: servers.filter((s) => s.status === "connected").length,
  };
  const capabilities: WorkflowBoard["capabilities"] = [];
  function resolve(
    name: WorkflowBoard["capabilities"][number]["name"],
    ...alternatives: string[][]
  ) {
    const i = alternatives.findIndex((set) => set.every((t) => tools.has(t)));
    capabilities.push({
      name,
      provider: alternatives[i]?.join(" + ") ?? null,
      state: i < 0 ? "unavailable" : i ? "fallback" : "available",
    });
  }
  resolve("locate", ["code_search.search"], ["filesystem.list_dir", "filesystem.read_file"]);
  resolve("patch", ["apply_patch"]);
  resolve("diagnostics", ["lsp_check"]);
  resolve("test", ["terminal.exec"]);
  const external =
    tools.has("mcp.call") && servers.some((s) => s.status === "connected" && s.tools.length);
  capabilities.push({
    name: "external",
    provider: external ? "mcp.call" : null,
    state: external
      ? "available"
      : tools.has("mcp.call") && servers.some((s) => s.status === "idle")
        ? "unchecked"
        : "unavailable",
  });
  return { capabilities, mcp };
}
export async function workflow(
  services: Services,
  input: WorkflowRequest,
  source: "WEB" | "VSCODE",
): Promise<WorkflowBoard> {
  const { sessionId } = input;
  const { store } = services;
  // A malformed project definition must fail before a gate or guidance write.
  const preview = await readiness(services, sessionId);
  const session = store.getConversation(sessionId);
  if (!projectRoot(session, services.backend.worktreeRoot))
    throw new WorkflowConflictError("請先加入專案。");
  if (input.action === "gate") store.setWorkflowGate(input, source);
  else if (input.action !== "read") store.changeGuidance(input, source);
  const { planSeq, notes, gates } = store.workflowInbox(sessionId);
  const tasks = store.listTasks(sessionId);
  // Expose the outcome of the current owner only. Commit identifiers, tool
  // errors, file names and model output never enter the checkpoint label.
  const checkpoints = new Map<string, WorkflowBoard["nodes"][number]["checkpoint"]>();
  for (const row of store.database
    .prepare(`SELECT t.id, t.status,
    json_extract(e.payload_json,'$.checkpointMismatch') AS drift,
    json_extract(e.payload_json,'$.recovered') AS recovered,
    json_type(e.payload_json,'$.verifiedHead') AS head,
    json_type(e.payload_json,'$.promotedTree') AS tree
    FROM events e JOIN tasks t ON e.session_id=t.session_id AND t.assigned_run_id=e.agent_run_id
    WHERE e.session_id=? AND e.event_type='TASK_UPDATED'
      AND t.id=json_extract(e.payload_json,'$.taskId')
      AND t.status=json_extract(e.payload_json,'$.status') AND t.status IN ('DONE','BLOCKED')`)
    .all(sessionId)) {
    const id = String(row.id);
    if (row.status === "DONE") {
      if (row.recovered) checkpoints.set(id, "recovered");
      else if (row.head) checkpoints.set(id, row.tree ? "promoted" : "committed");
    } else if (row.drift) checkpoints.set(id, "drift");
    else if (row.recovered) checkpoints.set(id, "uncertain");
  }
  const byId = new Map(tasks.map((t) => [t.id, t]));
  // Resolve layers without recursing into an untrusted graph. Unknown predecessors stay blocked.
  const depths = new Map<string, number>();
  for (let pass = 0; pass < tasks.length; pass++) {
    const size = depths.size;
    for (const task of tasks) {
      if (depths.has(task.id) || !task.dependencies.every((d) => depths.has(d))) continue;
      depths.set(
        task.id,
        task.dependencies.reduce((n, d) => Math.max(n, depths.get(d)! + 1), 0),
      );
    }
    if (depths.size === size || depths.size === tasks.length) break;
  }
  const planOrder = new Map(session.plan?.tasks.map((t, i) => [t.id, i]));
  const nodes = tasks
    .map(({ id, title, artifact, dependencies, status, attempt }) => ({
      id,
      title,
      verification: typeof artifact?.verification === "string" ? artifact.verification : "",
      dependencies,
      status,
      attempt,
      checkpoint: checkpoints.get(id),
      gate: gates.get(id) ?? { held: false, version: 0 },
      waiting: dependencies.filter((d) => byId.get(d)?.status !== "DONE"),
      depth: depths.get(id) ?? null,
    }))
    .sort(
      (a, b) =>
        (a.depth ?? Infinity) - (b.depth ?? Infinity) ||
        (planOrder.get(a.id) ?? Infinity) - (planOrder.get(b.id) ?? Infinity) ||
        a.id.localeCompare(b.id),
    );
  return workflowBoardSchema.parse({
    sessionId,
    planSeq,
    mode: session.workflowMode,
    notes: notes.filter((n) => byId.has(n.taskId)),
    nodes,
    ...preview,
  });
}
