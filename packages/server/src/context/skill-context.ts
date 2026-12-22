// SPDX-License-Identifier: Apache-2.0
import type { ToolObservation } from "@scrapyard/kernel";
import { type AgentMessageCodec, encodeContext } from "../plugins/agent-messages.js";
import { activatedSkillText } from "../skills/activation.js";
import type { SkillCatalogEntry } from "../skills/runtime.js";
import { type ContextBudget, estimateTokens } from "./budget.js";
import { VisibleInputIndex } from "./input-refinement.js";

type Catalog = {
  skillsCatalog?: Pick<SkillCatalogEntry, "name" | "description">[];
  additionalSkillNames?: string[];
};

// Keep discovery stable throughout a run. Preserve every selectable name, even
// when the names alone exceed the soft allowance. The hard window still applies.
export function modelSkillCatalog(
  entries: readonly SkillCatalogEntry[],
  budget: ContextBudget,
  maxTokens = 2048,
): Catalog {
  if (!entries.length) return {};
  const rows = entries.map(({ name, description }) => ({ name, description }));
  const allowance = Math.min(
    maxTokens,
    Math.floor((budget.contextWindow - budget.reserveTokens) / 10),
  );
  const preview = (count: number): Catalog => ({
    ...(count ? { skillsCatalog: rows.slice(0, count) } : {}),
    ...(count < rows.length
      ? { additionalSkillNames: rows.slice(count).map((row) => row.name) }
      : {}),
  });
  if (estimateTokens(encodeContext(preview(rows.length))) <= allowance) return preview(rows.length);
  let low = 0;
  let high = rows.length;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (estimateTokens(encodeContext(preview(mid))) <= allowance) low = mid;
    else high = mid;
  }
  return preview(low);
}

// Hybrid search returns a second path-bearing discovery list to the API.
// The model gets its own scoped directory. Keep every actual search result.
export function withoutSkillHints(observation: ToolObservation): ToolObservation {
  const { output } = observation;
  if (
    observation.name !== "code_search.search" ||
    !observation.ok ||
    !output ||
    typeof output !== "object" ||
    !("mode" in output) ||
    output.mode !== "hybrid" ||
    !("skills" in output) ||
    !Array.isArray(output.skills)
  )
    return observation;
  const { skills: _skills, ...matches } = output;
  return { ...observation, output: matches };
}

// References live only in this exact request. Rebuild from the proposed cut
// for each compaction candidate. A previous request is never an anchor.
export function refineSkillObservations(
  observations: ToolObservation[],
  cut: number,
  catalog: Catalog,
  activeSkills: ReadonlySet<string>,
  codec: AgentMessageCodec,
): ToolObservation[] {
  const descriptions = new Map(catalog.skillsCatalog?.map((row) => [row.name, row.description]));
  const first = new VisibleInputIndex();
  return observations.map((item, index) => {
    if (
      index < cut ||
      !item.ok ||
      item.name !== "skills.activate" ||
      !item.output ||
      typeof item.output !== "object"
    )
      return item;
    const { name, source, instructions, description, ...other } = item.output as Record<
      string,
      unknown
    >;
    if (
      typeof name !== "string" ||
      typeof source !== "string" ||
      typeof instructions !== "string" ||
      !instructions
    )
      return item;
    const key = activatedSkillText({ name, source, instructions });
    const prior =
      !activeSkills.has(key) && item.callId && !codec.truncated(item)
        ? first.first("activated-skill", key, item.callId)
        : undefined;
    const instructionsRef = activeSkills.has(key)
      ? { steering: true }
      : prior && prior !== item.callId
        ? { toolCallId: prior }
        : undefined;
    const omitDescription =
      typeof description === "string" && descriptions.get(name) === description;
    const projected =
      instructionsRef || omitDescription
        ? {
            ...item,
            output: {
              ...other,
              name,
              source,
              ...(!omitDescription && description !== undefined ? { description } : {}),
              ...(instructionsRef ? { instructionsRef } : { instructions }),
            },
          }
        : item;
    return projected;
  });
}
