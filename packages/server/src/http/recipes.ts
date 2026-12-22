// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import {
  type AgentDefinition,
  contextPolicySchema,
  type RecipeBook,
  type RecipeRequest,
  recipeBookSchema,
  savedRecipeSchema,
} from "@scrapyard/protocol";
import { minimalTool } from "../agents/tool-router.js";
import { WorkflowConflictError } from "../errors.js";
import type { Services } from "../services.js";
import { projectRoot, publicDescription, publicId } from "./integration-guard.js";

const digest = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const stale = () => new WorkflowConflictError("配方或對話設定已變更，請重新整理。");

function activeSession(services: Services, sessionId: string) {
  const session = services.store.getConversation(sessionId);
  if (!projectRoot(session, services.backend.worktreeRoot) || session.status === "COMPLETED")
    throw new WorkflowConflictError("需要進行中的專案對話。");
  return session;
}

function project(
  services: Services,
  sessionId: string,
  definitions: readonly AgentDefinition[],
): RecipeBook {
  const { store, integrations } = services;
  const session = activeSession(services, sessionId);
  const report = services.inspectPlugins(undefined, definitions);
  const routes = services.multiAgent.modelRoutes(definitions);
  const disabled = integrations.state(sessionId);
  // Session MCP opt-outs survive every recipe and are reflected in the role preview.
  const controls = integrations
    .controls(disabled.plugin)
    .map(({ name, tools }) => ({ name, tools }));
  const configurable = new Set(controls.flatMap((c) => c.tools));
  const roles = report.agents
    .filter((a) => publicId(a.name))
    .map((a) => ({
      name: a.name,
      tools: a.eligible.filter(
        (n) => publicId(n) && (configurable.has(n) || !disabled.tools.has(n)),
      ),
    }));
  const minimalTools = report.tools.map((t) => t.name).filter(minimalTool);
  const catalog = digest([
    controls,
    report.plugins.map((p) => [p.name, p.version]),
    report.tools,
    report.agents.map((a) => [a.name, a.eligible]),
    minimalTools,
    // Preserve catalogs without overrides. Do not hash prompts, descriptions or host model IDs.
    ...(definitions.length
      ? [
          report.agents.map((a) => [a.name, a.role, a.provider]),
          routes.map((r) => [r.agent, r.route, r.fallback]),
        ]
      : []),
  ]);
  const policy = store.contextPolicy(sessionId);
  const conditions = store.activationRules(sessionId);
  const current = {
    ...(conditions.length ? { conditions } : {}),
    disabled: controls.filter((c) => disabled.plugin.has(c.name)).map((c) => c.name),
    profile: policy.profile,
    strategy: policy.strategy ?? "inherit",
    minimal: policy.minimal ?? false,
    editor: policy.editor ?? "auto",
  };
  // Filter project events in SQLite. Never return another conversation's id, path or messages.
  const records = store.database
    .prepare(`WITH changes AS (
 SELECT e.seq,e.event_type,e.payload_json,
 ROW_NUMBER() OVER (PARTITION BY json_extract(e.payload_json,'$.id') ORDER BY e.seq DESC) position
 FROM events e JOIN sessions s ON e.session_id=s.id
 WHERE s.repo_id=? AND s.repo_path=? AND e.event_type IN ('AGENT_RECIPE_SAVED','AGENT_RECIPE_DELETED'))
 SELECT payload_json FROM changes WHERE position=1 AND event_type='AGENT_RECIPE_SAVED'
 ORDER BY seq DESC LIMIT 25`)
    .all(session.repoId, session.repoPath);
  const items = records.map((r) => savedRecipeSchema.parse(JSON.parse(String(r.payload_json))));
  const seq = store.database
    .prepare(
      "SELECT MAX(seq) n FROM events WHERE session_id=? AND event_type IN ('CONTEXT_POLICY_CHANGED','INTEGRATION_ACCESS_CHANGED','AGENT_RECIPE_APPLIED','WORK_AGENT_COMPOSED')",
    )
    .get(sessionId)?.n;
  const work = store.database
    .prepare(
      "SELECT 1 FROM workspace_submissions s JOIN work_members m USING(request_id) WHERE s.session_id=?",
    )
    .get(sessionId);
  const execution = work
    ? {
        current: store.workExecution(sessionId),
        editable: session.workflowMode === "PLAN" && session.status === "WAITING_APPROVAL",
        strongAvailable: services.multiAgent.strongCoderAvailable(),
        roles: routes
          .filter((r) => publicId(r.agent) && publicId(r.route))
          .map(({ agent, route, fallback }) => ({ agent, route, fallback })),
      }
    : undefined;
  const revision = digest([
    sessionId,
    catalog,
    seq,
    current,
    items.map((i) => i.id),
    execution,
    work ? session.version : null,
  ]);
  return recipeBookSchema.parse({
    sessionId,
    ...(execution ? { execution } : {}),
    current,
    items,
    controls,
    roles,
    minimalTools,
    revision,
    catalog,
  });
}
export async function recipes(
  services: Services,
  input: RecipeRequest,
  source: "WEB" | "VSCODE",
): Promise<RecipeBook> {
  const { sessionId } = input;
  // Load once before entering the SQLite transaction. Recheck mutable session
  // state and the revision inside commitRecipe using this same role snapshot.
  const session = activeSession(services, sessionId);
  const definitions = await services.agentDefinitions.loadProjectDefinitions(session.worktreePath);
  const read = () => project(services, sessionId, definitions);
  if (input.action === "list") return read();
  const { store } = services;
  store.commitRecipe(sessionId, source, () => {
    const book = read();
    if (input.revision !== book.revision) throw stale();
    if (input.action === "save") {
      const title = input.title.normalize("NFC");
      if (
        !publicDescription(title) ||
        book.items.some((r) => r.title.toLowerCase() === title.toLowerCase()) ||
        book.items.length >= 24
      )
        throw new WorkflowConflictError("請使用不同的簡短名稱。每個專案最多可保留 24 個配方。");
      if (
        [...input.spec.disabled, ...(input.spec.conditions ?? []).map((r) => r.plugin)].some(
          (name) => !book.controls.some((c) => c.name === name),
        )
      )
        throw stale();
      const payload = savedRecipeSchema.parse({
        id: randomUUID(),
        title,
        catalog: book.catalog,
        spec: {
          ...input.spec,
          disabled: [...input.spec.disabled].sort(),
          ...(input.spec.conditions
            ? {
                conditions: input.spec.conditions
                  .slice()
                  .sort((a, b) => a.plugin.localeCompare(b.plugin)),
              }
            : {}),
        },
      });
      return [{ type: "AGENT_RECIPE_SAVED", payload }];
    }
    const composition =
      input.action === "compose"
        ? [{ type: "WORK_AGENT_COMPOSED" as const, payload: input.execution }]
        : [];
    if (input.action === "compose") {
      if (!book.execution?.editable || (input.execution.strong && !book.execution.strongAvailable))
        throw stale();
      if (!input.id) return composition;
    }
    const item = book.items.find((i) => i.id === input.id);
    if (!item) throw stale();
    if (input.action === "delete")
      return [{ type: "AGENT_RECIPE_DELETED", payload: { id: item.id } }];
    if (item.catalog !== book.catalog) throw stale();
    const { spec } = item;
    const events = book.controls
      .filter((c) => book.current.disabled.includes(c.name) !== spec.disabled.includes(c.name))
      .map((c) => ({
        type: "INTEGRATION_ACCESS_CHANGED" as const,
        payload: { kind: "plugin", name: c.name, enabled: !spec.disabled.includes(c.name) },
      }));
    const policy = store.contextPolicy(sessionId);
    const rest = { ...policy };
    delete rest.strategy;
    const next = contextPolicySchema.parse({
      ...rest,
      version: policy.version + 1,
      profile: spec.profile,
      minimal: spec.minimal,
      editor: spec.editor,
      ...(spec.strategy === "inherit" ? {} : { strategy: spec.strategy }),
    });
    const policyChanged =
      book.current.profile !== spec.profile ||
      book.current.editor !== spec.editor ||
      book.current.minimal !== spec.minimal ||
      book.current.strategy !== spec.strategy;
    const rulesChanged =
      JSON.stringify(book.current.conditions ?? []) !== JSON.stringify(spec.conditions ?? []);
    if (!events.length && !policyChanged && !rulesChanged) return composition;
    return [
      ...composition,
      ...events,
      ...(policyChanged ? [{ type: "CONTEXT_POLICY_CHANGED" as const, payload: next }] : []),
      { type: "AGENT_RECIPE_APPLIED", payload: { id: item.id, conditions: spec.conditions ?? [] } },
    ];
  });
  return read();
}
