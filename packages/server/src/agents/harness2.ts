// SPDX-License-Identifier: Apache-2.0
// Independent implementation of two-level harness refinement for Scrapyard ACT.
import { createHash } from "node:crypto";
import type { ToolObservation } from "@scrapyard/kernel";
import {
  type AgentDefinition,
  type Comparison,
  type Harness2Options,
  type RefinementTactic,
  tacticSchema,
} from "@scrapyard/protocol";
import { z } from "zod";
import type { AgentToolDescriptor } from "../model/types.js";
import type { EventStore } from "../store/event-store.js";

const guidance = {
  inspect:
    "Read the target before editing. Match the surrounding text exactly and use a minimal edit.",
  contract:
    "Use only the supplied function names and argument schemas. Inspect results before trying a different call.",
  audit: "Check the changed lines against each acceptance condition. Avoid unrelated adjustments.",
  bindings:
    "Check which declaration each affected name resolves to and leave unrelated names alone.",
  symbol:
    "For a symbol rename, locate its declaration. Prefer lsp_refactor with rename_symbol if offered. Preserve literals and shadowed names.",
  references:
    "Inspect imports and call sites. Distinguish references from matching text in strings and comments.",
  tests:
    "Separate the failing case from the nearest passing case. Preserve existing assertions and fixtures.",
  boundary: "Trace the boundary condition and preserve the behavior on both sides of it.",
  scope:
    "Identify the smallest file and symbol that own the requested behavior. Preserve the public interface unless asked to change it.",
  format:
    "Keep the file's indentation, line endings and conventions. Verify the exact requested content.",
};
type Tactic = RefinementTactic;
type Domain = "rename" | "testing" | "implementation";
const domainEdits: Record<Domain, Tactic[]> = {
  rename: ["bindings", "references", "symbol"],
  testing: ["tests", "boundary", "format"],
  implementation: ["scope", "format", "boundary"],
};
const tacticsSchema = z.array(tacticSchema).max(9);
const libraryEntry = z.object({ supported: tacticsSchema, adopted: tacticsSchema });
type Phase = "reference" | "invariant" | "domain" | "compose";
type Evidence = {
  phase: Phase;
  lane: number;
  approved: boolean;
  failures: number;
  outcome: TrialOutcome;
  tokens: number;
  tactics: Tactic[];
};
export type HarnessTrial = {
  phase: Phase;
  lane: number;
  tactics: Tactic[];
  guidance: string[];
  history: Evidence[];
  supported: Tactic[];
  considered: number[];
};
export type TrialOutcome =
  | "approved"
  | "verifier-rejected"
  | "no-edit"
  | "execution-error"
  | "diagnostics"
  | "hook"
  | "budget"
  | "cancelled";
type Outcome<T> = {
  outcome: TrialOutcome;
  runId: string;
  output: T | null;
  digest: string | null;
  tokens: number;
  failures: number;
  ms: number;
};
type Result<T> = Outcome<T> & { spec: HarnessTrial; seq: number };
type Run<T> = {
  store: EventStore;
  sessionId: string;
  parent: string;
  task: string;
  base: string;
  library: string;
  domain: Domain;
  options: Harness2Options;
  signal: AbortSignal;
  execute: (spec: HarnessTrial, index: number) => Promise<Outcome<T>>;
  promote: (approved: T) => Promise<void>;
};

export function taskDomain(text: string): Domain {
  if (/\brename\b|重新命名|更名|改名/i.test(text)) return "rename";
  if (/\b(tests?|specs?|regression)\b|測試|回歸/i.test(text)) return "testing";
  return "implementation";
}

export function libraryKey(
  repo: string,
  domain: Domain,
  models: string[],
  options: Harness2Options,
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "scrapyard-h2-v1",
        repo,
        domain,
        models,
        options.mode,
        options.k,
        options.seed,
      ]),
    )
    .digest("hex");
}

// Probe code may read and mutate its own checkout. No remote operations,
// terminals, commits, installable commands or model-selected permission changes.
const readOnly = [
  "filesystem.read_file",
  "filesystem.list_dir",
  "code_search.search",
  "code_search.read_symbol",
  "lsp_check",
];
export function trialDefinition(def: AgentDefinition): AgentDefinition {
  const allowed =
    def.role === "coder" ? [...readOnly, "apply_patch", "ast_rewrite", "lsp_refactor"] : readOnly;
  return { ...def, toolNames: def.toolNames.filter((name) => allowed.includes(name)) };
}

// Change only the model-visible subset. Each tool still goes through the scoped bus.
export function trialTools(
  trial: HarnessTrial,
  descriptors: AgentToolDescriptor[],
  observations: ToolObservation[],
) {
  const reads = ["filesystem.read_file", "code_search.read_symbol"];
  if (
    trial.tactics.includes("inspect") &&
    !observations.some((o) => o.ok && reads.includes(o.name))
  ) {
    return descriptors.filter((d) => d.readOnly && reads.includes(d.name));
  }
  if (
    trial.tactics.includes("symbol") &&
    descriptors.some((d) => d.name === "lsp_refactor") &&
    !observations.some((o) => o.name === "lsp_refactor")
  ) {
    return descriptors.filter((d) => d.readOnly || d.name === "lsp_refactor");
  }
  return descriptors;
}

function evidence<T>({ spec, output, tokens, failures, outcome }: Result<T>): Evidence {
  return {
    outcome,
    phase: spec.phase,
    lane: spec.lane,
    tactics: spec.tactics,
    approved: output !== null,
    tokens,
    failures,
  };
}

// Avoid timing noise. Compare cost only for byte-identical approved edits.
function compare<T>(after: Result<T>, before: Result<T>): Comparison {
  if (after.output === null) return "no-gain";
  if (before.output === null) return "new-pass";
  if (after.failures !== before.failures)
    return after.failures < before.failures ? "fewer-failures" : "more-failures";
  if (after.digest !== before.digest) return "different-edit";
  return after.tokens > 0 && after.tokens < before.tokens * 0.95 ? "lower-cost" : "no-gain";
}

function gain<T>(after: Result<T>, before: Result<T>): boolean {
  const result = compare(after, before);
  return result === "new-pass" || result === "fewer-failures" || result === "lower-cost";
}

function select<T>(pool: Result<T>[], offset = 0) {
  const verified = pool.filter((r) => r.output !== null);
  const candidates = verified.length ? verified : pool;
  const rotated = candidates
    .slice(offset % candidates.length)
    .concat(candidates.slice(0, offset % candidates.length));
  return rotated.reduce((a, b) => (gain(b, a) ? b : a));
}

async function batch<T>(jobs: (() => Promise<T>)[], width: number) {
  const items: T[] = [];
  for (let i = 0; i < jobs.length; i += width) {
    const group = await Promise.allSettled(jobs.slice(i, i + width).map((run) => run()));
    for (const item of group) {
      if (item.status === "rejected") throw item.reason;
      items.push(item.value);
    }
  }
  return items;
}

export class Harness2 {
  private readonly queues = new Map<string, Promise<void>>();
  // Same-domain tasks see a frozen prefix of the library, including after restart.
  async run<T>(input: Run<T>) {
    const previous = this.queues.get(input.library) ?? Promise.resolve();
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.queues.set(input.library, done);
    await previous;
    try {
      return await this.refine(input);
    } finally {
      release();
      if (this.queues.get(input.library) === done) this.queues.delete(input.library);
    }
  }

  private async refine<T>(input: Run<T>) {
    const { store, sessionId, parent, task, base, domain, options, library, signal } = input;
    const { mode, k, seed } = options;
    const prior = store.harnessLibrary(library).map((event) => libraryEntry.parse(event.payload));
    const learned = [
      ...new Set(
        prior.flatMap((entry) => entry.supported.filter((t) => entry.adopted.includes(t))),
      ),
    ];
    const history: Result<T>[] = [];
    const lanes = Array.from({ length: k }, (_, i) => i);
    let count = 0;
    const run = async (
      phase: Phase,
      lane: number,
      tactics: Tactic[],
      context: Result<T>[],
      supported: Tactic[] = [],
    ): Promise<Result<T>> => {
      signal.throwIfAborted();
      const spec: HarnessTrial = {
        phase,
        lane,
        tactics,
        guidance: tactics.map((t) => guidance[t]),
        history: context.map(evidence),
        supported,
        considered: context.map((r) => r.seq),
      };
      const attempt = await input.execute(spec, count++);
      const event = store.appendEvent(sessionId, attempt.runId, "HARNESS2_TRIAL", {
        task,
        base,
        library,
        domain,
        ...options,
        phase,
        lane,
        tactics,
        supported,
        considered: spec.considered,
        outcome: attempt.outcome,
        approved: attempt.output !== null,
        digest: attempt.digest,
        tokens: attempt.tokens,
        failures: attempt.failures,
        ms: attempt.ms,
      });
      signal.throwIfAborted();
      if (attempt.outcome === "budget") throw new Error("Harness² session token budget exceeded");
      return { ...attempt, spec, seq: event.seq };
    };
    const width = mode === "parallel" ? 2 : 1;
    const refs = await batch(
      lanes.map((i) => () => run("reference", i, [], [])),
      width,
    );
    history.push(...refs);
    const successors: Result<T>[] = [];
    const reference = select(refs, seed);
    let current = reference;
    const proposals = (lane: number, baseline: Result<T>, context: Result<T>[]) => {
      const propose = (kind: "invariant" | "domain") => {
        const choices: Tactic[] =
          kind === "domain"
            ? domainEdits[domain]
            : baseline.failures || !baseline.output
              ? ["contract", "inspect", "audit"]
              : ["inspect", "audit", "contract"];
        const order = [
          ...learned.filter((t) => choices.includes(t)),
          ...choices.slice(seed % choices.length),
          ...choices.slice(0, seed % choices.length),
        ];
        const available = [...new Set(order)].filter((t) => !baseline.spec.tactics.includes(t));
        const untried = available.filter(
          (t) => !context.some((r) => r.spec.phase === kind && r.spec.tactics.includes(t)),
        );
        const pool = untried.length ? untried : available;
        const tactic = pool[(mode === "parallel" ? lane : 0) % pool.length];
        return () =>
          run(
            kind,
            lane,
            tactic ? [...baseline.spec.tactics, tactic] : baseline.spec.tactics,
            context,
          );
      };
      return [propose("invariant"), propose("domain")];
    };
    const compose = (
      lane: number,
      baseline: Result<T>,
      probes: Result<T>[],
      context: Result<T>[],
    ) => {
      const supported: Tactic[] = [];
      for (const kind of ["invariant", "domain"] as const) {
        const positive = probes.filter((p) => p.spec.phase === kind && gain(p, baseline));
        if (positive.length) {
          const best = select(positive, lane + seed);
          supported.push(...best.spec.tactics.filter((t) => !baseline.spec.tactics.includes(t)));
        }
      }
      const recipe = [...new Set([...baseline.spec.tactics, ...supported])];
      return run("compose", lane, recipe, context, [...new Set(supported)]);
    };
    if (mode === "parallel") {
      const probes = await batch(
        lanes.flatMap((i) => proposals(i, reference, [...history])),
        width,
      );
      history.push(...probes);
      successors.push(
        ...(await batch(
          lanes.map((i) => () => compose(i, reference, probes, [...history])),
          width,
        )),
      );
    } else {
      for (const lane of lanes) {
        const probes = await batch(proposals(lane, current, [...history]), 1);
        history.push(...probes);
        const next = await compose(lane, current, probes, [...history]);
        history.push(next);
        successors.push(next);
        if (next.output !== null && (current.output === null || !gain(current, next)))
          current = next;
      }
    }
    const chosen = select(successors, seed);
    signal.throwIfAborted();
    if (chosen.output === null) throw new Error("Harness² found no verified composition");
    // A recovered retry cannot invalidate a byte-identical, independently
    // verified edit. It still counts against transferring that strategy.
    if (
      reference.output !== null &&
      reference.digest !== chosen.digest &&
      reference.failures < chosen.failures
    )
      throw new Error("Harness² composition regressed against the verified reference");
    await input.promote(chosen.output);
    // Selection alone is insufficient. Only transfer improvements observed
    // both in a probe and after the composed harness ran independently.
    const supported = gain(chosen, reference)
      ? chosen.spec.tactics.filter((t) =>
          successors.some((r) => r.spec.supported.includes(t) && gain(r, reference)),
        )
      : [];
    store.appendEvent(sessionId, parent, "HARNESS2_ADOPTED", {
      task,
      base,
      library,
      domain,
      ...options,
      comparison: compare(chosen, reference),
      reference: reference.seq,
      selected: chosen.seq,
      adopted: chosen.spec.tactics,
      supported,
      prior: learned,
      attempts: count,
    });
    return { winner: chosen.output, candidatesTried: count, repairRounds: 0, escalated: false };
  }
}
