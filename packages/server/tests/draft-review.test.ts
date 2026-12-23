// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { z } from "zod";
import { draftInstruction, thirdDraft } from "../src/persistence/draft-review.js";

it("[draft.challenge] retains an independent third attempt when the evidence is ambiguous", () => {
  const draft = { seed: 401, patch: "a".repeat(64) };
  const second = { seed: 809, patch: draft.patch };
  const newSeed = 1223;
  expect(thirdDraft([draft, second], newSeed)).toBe("challenge");
  for (const past of [
    [draft, draft],
    [draft],
    [draft, { ...second, patch: "b".repeat(64) }],
    [draft, { ...second, patch: "" }],
    [draft, second, second],
  ])
    expect(thirdDraft(past, newSeed)).toBe("independent");
  expect(thirdDraft([draft, second], 401)).toBe("independent");
  expect(draftInstruction("independent")).toBe("");
  expect(draftInstruction("challenge")).toContain("counterexample");
});
it("[draft.replay] replays all twenty observed triples including the different third result", () => {
  const count = z.int().positive();
  const trial = z.strictObject({ seed: count, variant: count.max(3), tokens: count, ms: count });
  const receipt = z.strictObject({ group: count, trials: z.tuple([trial, trial, trial]) });
  const rows = readFileSync("docs/evidence/drafts-v0.73.0.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((s) => receipt.parse(JSON.parse(s)));
  expect(new Set(rows.map((row) => row.group)).size).toBe(20);
  const challenges = rows.filter(
    ({ trials: [a, b, c] }) =>
      thirdDraft(
        [a, b].map((t) => ({ seed: t.seed, patch: String(t.variant).repeat(64) })),
        c.seed,
      ) === "challenge",
  );
  expect(challenges).toHaveLength(14);
  const different = challenges.filter(({ trials: [a, , c] }) => a.variant !== c.variant);
  expect(different).toHaveLength(1);
  expect(different[0]?.trials.map((t) => t.tokens)).toEqual([13684, 13902, 13928]);
  expect(
    challenges
      .filter(({ trials: [a, , c] }) => a.variant === c.variant)
      .reduce((sum, r) => sum + r.trials[2].tokens, 0),
  ).toBe(199912);
});
