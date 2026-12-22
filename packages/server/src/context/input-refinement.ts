// SPDX-License-Identifier: Apache-2.0

import type { ToolObservation } from "@scrapyard/kernel";
import type { ContextManagement } from "@scrapyard/plugins";
import type { AgentMessageCodec } from "../plugins/agent-messages.js";

/** One projection, one visibility boundary. Supply only a complete item that
 * will be present in this projection. No cross-request cache or fuzzy match. */
export class VisibleInputIndex {
  private readonly scopes = new Map<string, Map<string, string>>();

  first(scope: string, identity: string, locator: string): string | undefined {
    let entries = this.scopes.get(scope);
    if (!entries) {
      entries = new Map();
      this.scopes.set(scope, entries);
    }
    const prior = entries.get(identity);
    if (prior === undefined) entries.set(identity, locator);
    return prior;
  }
}

export type RefinementPolicy = NonNullable<ContextManagement["refinement"]>;
type InputIdentity = { scope: string; identity: string; locator: string };

// Extensions are server-owned TypeScript. External manifests may select only
// validated policy names. Unclassified items always pass through unchanged.
export type InputRule<T> = {
  identify: (item: T, position: number) => InputIdentity | undefined;
  repeat: (item: T, first: string) => T | undefined;
};
export function projectInputs<T>(items: readonly T[], rule: InputRule<T>) {
  const visible = new VisibleInputIndex();
  const result: T[] = [];
  let references = 0;
  for (const [position, item] of items.entries()) {
    const key = rule.identify(item, position);
    const prior = key && visible.first(key.scope, key.identity, key.locator);
    if (prior === undefined) {
      result.push(item);
      continue;
    }
    const projected = rule.repeat(item, prior);
    if (projected !== item) references++;
    if (projected !== undefined) result.push(projected);
  }
  return { items: result, references };
}

// Never infer read safety from an arbitrary tool name or discard a failure,
// mutation receipt, interrupted command, evidence page, or partial answer.
const repeatableReads = new Set([
  "filesystem.read_file",
  "filesystem.list_dir",
  "code_search.repo_map",
  "code_search.search",
  "code_search.read_symbol",
  "code_search.symbol_nav",
  "search.literal",
  "git.status",
  "git.diff",
  "git.log",
  "git.show",
  "git.blame",
  "git.branch_diff",
  "github.issue_read",
  "github.pr_checks",
  "mcp.search_tools",
]);

export function refineRepeatedReads(
  observations: ToolObservation[],
  cut: number,
  codec: AgentMessageCodec,
  policy: RefinementPolicy = {},
) {
  const { items, references } = projectInputs(observations, {
    identify(obs, i) {
      if (
        i < cut ||
        (policy.sources &&
          !policy.sources.includes(obs.name === "terminal.exec" ? "logs" : "reads")) ||
        !obs.ok ||
        obs.error ||
        !obs.callId ||
        (!repeatableReads.has(obs.name) && obs.name !== "terminal.exec") ||
        String(obs.arguments?.path).startsWith("evidence:")
      )
        return;
      const encoded = codec.observation(obs);
      if (encoded.length < (policy.min_repeat_chars ?? 160) || codec.truncated(obs)) return;
      const value = obs.output;
      if (
        value &&
        typeof value === "object" &&
        ("uri" in value || "unavailable" in value || ("truncated" in value && value.truncated))
      )
        return;
      const terminal = obs.name === "terminal.exec";
      // Keep each invocation and status independently visible. Only replace
      // identical successful streams, never terminal errors or partial logs.
      if (
        terminal &&
        (!value ||
          typeof value !== "object" ||
          !("exitCode" in value) ||
          value.exitCode !== 0 ||
          !("timedOut" in value) ||
          value.timedOut !== false ||
          !("stdout" in value) ||
          typeof value.stdout !== "string" ||
          !("stderr" in value) ||
          value.stderr !== "")
      )
        return;
      const scope = JSON.stringify([obs.name, obs.arguments ?? {}]);
      return { scope, identity: encoded, locator: obs.callId };
    },
    repeat(obs, prior) {
      if (!prior || prior === obs.callId) return obs;
      const value = obs.output;
      const terminal = obs.name === "terminal.exec";
      const output = terminal
        ? { ...(value as Record<string, unknown>), stdout: { sameStdoutAsToolCall: prior } }
        : { sameResultAsToolCall: prior };
      const candidate = { ...obs, output };
      if (
        codec.truncated(candidate) ||
        codec.observation(candidate).length >= codec.observation(obs).length
      )
        return obs;
      return candidate;
    },
  });
  return { observations: items, references };
}

// Preserve the number, order and attribution of independent Explorer reports.
// Pointers are generated only for large identical fields in this handoff.
export function refineHandoff(artifacts: Record<string, unknown>, policy: RefinementPolicy = {}) {
  const result = { ...artifacts };
  if (policy.sources && !policy.sources.includes("reports")) return result;
  const summaries = result.explorerSummaries;
  if (!Array.isArray(summaries)) return result;
  const visible = new VisibleInputIndex();
  result.explorerSummaries = summaries.map((entry: unknown) => {
    if (
      !entry ||
      typeof entry !== "object" ||
      !("agentRunId" in entry) ||
      typeof entry.agentRunId !== "string" ||
      !entry.agentRunId
    )
      return entry;
    const row: Record<string, unknown> = { ...entry };
    for (const field of ["content", "artifact"]) {
      const key = JSON.stringify(row[field]);
      if (!key || key.length < (policy.min_repeat_chars ?? 160) || `${field}Ref` in row) continue;
      const source = visible.first(field, key, entry.agentRunId);
      if (!source || source === entry.agentRunId || source.length + 48 >= key.length) continue;
      delete row[field];
      row[`${field}Ref`] = { agentRunId: source };
    }
    return row;
  });
  return result;
}

// Only automatic corrective turns added by this request's retry loop are
// eligible. A repeated invalid reply and its correction form one unit.
export function correctionWriter<T extends { role: string; content: string | null }>(
  messages: T[],
) {
  const visible = new VisibleInputIndex();
  return (...group: T[]) => {
    const key = JSON.stringify(group);
    if (visible.first("correction", key, String(messages.length)) === undefined)
      messages.push(...group);
  };
}

// Work with the already selected cards. An entry excluded by the evidence
// budget cannot be the target of a reference, even if its digest matches.
type EvidenceCard = {
  index: number;
  tool: string;
  ok: boolean;
  finding?: string;
  uri?: string;
  sameFindingAsIndex?: number;
};
export function refineEvidenceCards(
  cards: EvidenceCard[],
  identity: (index: number) => string | undefined,
  policy: RefinementPolicy = {},
) {
  if (policy.sources && !policy.sources.includes("evidence")) return cards;
  return projectInputs(cards, {
    identify(card) {
      if (
        !card.ok ||
        !card.uri ||
        !card.finding ||
        card.finding.length < Math.floor((policy.min_repeat_chars ?? 160) / 2)
      )
        return;
      const source = identity(card.index);
      if (source) return { scope: source, identity: card.finding, locator: String(card.index) };
    },
    repeat(card, first) {
      const { finding: _finding, ...meta } = card;
      return { ...meta, sameFindingAsIndex: Number(first) };
    },
  }).items;
}
