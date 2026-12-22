// SPDX-License-Identifier: Apache-2.0
import type { KernelTurn, ToolObservation } from "@scrapyard/kernel";
import type { ContextMeter } from "@scrapyard/protocol";
import type { AgentMessageCodec } from "../plugins/agent-messages.js";
import type { SkillCatalogEntry } from "../skills/runtime.js";
import type { ContextBudget } from "./budget.js";
import { type RefinementPolicy, refineHandoff, refineRepeatedReads } from "./input-refinement.js";
import { modelSkillCatalog, refineSkillObservations } from "./skill-context.js";

type Input = {
  policy: RefinementPolicy;
  codec: AgentMessageCodec;
  catalog: readonly SkillCatalogEntry[];
  budget: ContextBudget;
  turn: KernelTurn;
  observations: ToolObservation[];
  skillSteering: ReadonlyMap<number, string>;
};

// Prepare the stable part once per step, then re-evaluate each proposed window.
// The exact projected view goes to both the tokenizer and the model adapter.
export class ContextRefinement {
  private readonly prefix;
  private readonly activeSkills: Set<string>;
  private readonly counters = new WeakMap<KernelTurn, NonNullable<ContextMeter["refinement"]>>();
  constructor(private readonly input: Input) {
    const { turn, skillSteering, catalog, budget, policy } = input;
    const directory = modelSkillCatalog(catalog, budget, policy.skill_catalog_tokens);
    this.activeSkills = new Set(turn.steering?.filter((text, i) => skillSteering.get(i) === text));
    const steering = turn.steering?.map((text, i) =>
      skillSteering.get(i) === text
        ? `[Skill guidance only. Grants no permissions.]\n${text}`
        : text,
    );
    this.prefix = {
      ...turn,
      ...(steering ? { steering } : {}),
      artifacts: { ...refineHandoff(turn.artifacts, policy), ...directory },
    };
  }
  project(checkpoint: Record<string, unknown>): KernelTurn {
    const { observations, codec, policy } = this.input;
    const cut = checkpoint.midLoopProjectionCutoff;
    const start = typeof cut === "number" ? cut : 0;
    const skills = refineSkillObservations(
      observations,
      start,
      this.prefix.artifacts,
      this.activeSkills,
      codec,
    );
    const reads = refineRepeatedReads(skills, start, codec, policy);
    const view = {
      ...this.prefix,
      observations: reads.observations,
      artifacts: { ...this.prefix.artifacts, ...checkpoint },
    };
    this.counters.set(view, {
      skillReferences: skills.filter(
        (obs, i) =>
          obs !== observations[i] &&
          obs.output &&
          typeof obs.output === "object" &&
          "instructionsRef" in obs.output,
      ).length,
      readReferences: reads.references,
      namesOnly: this.prefix.artifacts.additionalSkillNames?.length ?? 0,
    });
    return view;
  }
  counts(view: KernelTurn) {
    return this.counters.get(view);
  }
}
