// SPDX-License-Identifier: Apache-2.0
// A different third seed can produce a different, useful answer. Keep all
// three attempts and ask for a counterexample without sharing draft text.
export type DraftMode = "independent" | "challenge";

interface DraftReceipt {
  seed: number;
  patch: string;
}

export function thirdDraft(accepted: readonly DraftReceipt[], targetSeed: number): DraftMode {
  const [a, b] = accepted;
  if (
    accepted.length !== 2 ||
    !a ||
    !b ||
    ![a.seed, b.seed, targetSeed].every(Number.isSafeInteger) ||
    new Set([a.seed, b.seed, targetSeed]).size !== 3 ||
    !/^[0-9a-f]{64}$/.test(a.patch) ||
    a.patch !== b.patch
  )
    return "independent";
  return "challenge";
}

export function draftInstruction(mode: DraftMode) {
  if (mode === "independent") return "";
  return "Before editing, look for one boundary input that could disprove the proposed change. Trace the expected output from the original contract. If the change is still justified, make one bounded edit. Describe the counterexample or explain why the change is unnecessary. Do not run generated code or claim tests passed.";
}
