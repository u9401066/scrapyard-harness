// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import {
  type ImprovementRun,
  type ImprovementWork,
  improvementRunSchema,
  improvementTargets,
  improvementWorkSchema,
} from "@scrapyard/protocol";
import { z } from "zod";

const work = improvementWorkSchema.shape;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const draftId = z.string().regex(/^draft-[a-f0-9]{24}$/);
const coordinates = z.object({
  revision: z.string().regex(/^[a-f0-9]{40}$/),
  base: digest,
  slot: z.int().min(0).max(255),
});
const proposal = coordinates.extend({ ideaId: draftId, ideaHash: digest });
const draft = coordinates.extend({ id: draftId });

// Classification is operator-supplied. An untrusted receipt may never label its
// own topic, even when its proposed text happens to match a public label.
const topic = z.strictObject({
  id: draftId,
  area: improvementRunSchema.shape.area,
  slot: coordinates.shape.slot,
  base: digest,
  ideaHash: digest,
  started: improvementRunSchema.shape.started,
  mode: work.mode.unwrap(),
  topic: work.topic.unwrap(),
});
const topicTarget = {
  "caption-cr": "codeCaption",
  "caption-crlf": "codeCaption",
  "nonfinite-limit": "planInputWindow",
  "identifier-failure": "finding",
  "unicode-clip": "clip",
} satisfies Record<NonNullable<ImprovementWork["topic"]>, NonNullable<ImprovementWork["target"]>>;
export const topicIndex = z
  .array(topic.optional().catch(undefined))
  .max(20)
  .optional()
  .catch(undefined);

const discovery = z.object({
  symbol: work.target.catch(undefined),
  mode: work.mode.catch(undefined),
  rejection: work.rejection.catch(undefined),
});
const changes = z.object({
  lines: z.tuple([work.added.unwrap(), work.removed.unwrap()]).optional().catch(undefined),
  hunks: z
    .array(
      z
        .string()
        .max(64)
        .regex(/^-\d+(?:,\d+)? \+\d+(?:,\d+)?$/),
    )
    .max(1024)
    .optional()
    .catch(undefined),
  inspection: z.object({ hash: digest }).optional().catch(undefined),
  contentHash: digest.optional().catch(undefined),
  independent: z.object({ implementationChanged: z.boolean() }).optional().catch(undefined),
  patch: digest.optional().catch(undefined),
});

type Entry = { run: ImprovementRun; raw: unknown };
type Group = { parent: ImprovementRun; variants: Map<string, number> };

// Use only an explicit accepted proposal inside the bounded feed. Neither the
// area nor a historical slot alone establishes a target or a relationship.
function thread(area: string, key: z.infer<typeof coordinates>, id: string) {
  return createHash("sha256")
    .update(JSON.stringify([key.revision, key.base, area, key.slot, id]))
    .digest("hex")
    .slice(0, 20);
}

export function projectWork(entries: Entry[], topics: z.infer<typeof topicIndex>) {
  const groups = new Map<string, Group | null>();
  for (const { run, raw } of entries) {
    if (run.kind !== "discovery") continue;
    const { symbol, mode, rejection } = discovery.parse(raw);
    const info: ImprovementWork = {};
    if (symbol && improvementTargets[run.area].some((name) => name === symbol))
      info.target = symbol;
    if (mode) info.mode = mode;
    if (rejection && run.status === "invalid") info.rejection = rejection;
    if (Object.keys(info).length) run.work = info;
    if (run.status !== "proposed" || !info.target) continue;
    const parsed = proposal.safeParse(raw);
    if (!parsed.success) continue;
    const p = parsed.data;
    const id = thread(run.area, p, p.ideaId);
    if (groups.has(id)) {
      // Duplicate parent identities are ambiguous. Keep the individual runs.
      const prior = groups.get(id);
      if (prior?.parent.work) delete prior.parent.work.thread;
      groups.set(id, null);
      continue;
    }
    const matches = topics?.filter(
      (t) =>
        t?.id === p.ideaId &&
        t.base === p.base &&
        t.slot === p.slot &&
        t.area === run.area &&
        t.ideaHash === p.ideaHash &&
        t.started === run.started &&
        t.mode === info.mode,
    );
    const label = matches?.length === 1 ? matches[0]?.topic : undefined;
    if (label && topicTarget[label] === info.target) info.topic = label;
    info.thread = id;
    groups.set(id, { parent: run, variants: new Map() });
  }
  // The feed is newest-first. Assign ordinals from the oldest visible draft
  // so appending a new attempt cannot renumber the previous candidates.
  for (const { run, raw } of [...entries].reverse()) {
    if (run.kind === "discovery" || run.kind === "other") continue;
    const parsed = run.kind === "draft" ? draft.safeParse(raw) : undefined;
    const group = parsed?.success
      ? groups.get(thread(run.area, parsed.data, parsed.data.id))
      : undefined;
    const linked =
      group && group.parent.started < run.started && (group.parent.ended ?? 0) <= run.started
        ? group
        : undefined;
    const info: ImprovementWork = { ...linked?.parent.work };
    const change = changes.parse(raw);
    if (change.lines) [info.added, info.removed] = change.lines;
    if (change.hunks) info.hunks = change.hunks.length;
    if (change.inspection && change.contentHash)
      info.checked = change.inspection.hash === change.contentHash;
    if (change.independent && info.checked !== false)
      info.changed = change.independent.implementationChanged;
    if (linked && change.patch) {
      const { variants } = linked;
      if (!variants.has(change.patch)) variants.set(change.patch, variants.size + 1);
      info.variant = variants.get(change.patch);
    }
    if (Object.keys(info).length) run.work = info;
  }
  return entries.map(({ run }) => run);
}
