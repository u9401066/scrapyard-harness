// SPDX-License-Identifier: Apache-2.0
import { improvementLaneIds } from "@scrapyard/protocol";

// The local supervisor owns one exclusive queue. Only discovery admission is per lane.
export const lanes = improvementLaneIds;
export type Lane = (typeof lanes)[number];
const hour = 3600000;
const day = 24 * hour;

interface Trial {
  lane?: Lane;
  kind: string;
  status: string;
  started: number;
  ended?: number;
}

// Count activity across releases without turning the count into a stop signal.
// The supervisor supplies only groups from the pinned revision awaiting tests.
// A delayed discovery never blocks verifying or drafting an existing proposal.
export function discoveryWindow(
  history: readonly Trial[],
  lane: Lane,
  now: number,
  awaitingTests = 0,
) {
  if (!Number.isSafeInteger(awaitingTests) || awaitingTests < 0)
    throw Error("Invalid review backlog");
  const scans = history
    .filter(
      (r) =>
        (r.lane ?? "glimmer") === lane &&
        r.kind === "discovery" &&
        r.status !== "busy" &&
        r.status !== "running" &&
        r.started > now - day &&
        r.started <= now,
    )
    .sort((a, b) => a.started - b.started);
  const last = scans.slice(-3);
  const ended = last.at(-1)?.ended;
  const discoveries24h = scans.length;
  const repeated = (statuses: string[]) =>
    last.length === 3 && last.every((r) => statuses.includes(r.status));
  if (
    ended &&
    ended + hour > now &&
    repeated(["unavailable", "timeout", "worker-error", "invalid"])
  )
    return { state: "discovery-backoff", earliest: ended + hour, discoveries24h };
  const quiet = ended && repeated(["duplicate", "skip", "invalid"]) ? ended + hour / 2 : 0;
  // Spread new proposals while tests catch up. Recheck the queue on every tick
  // so clearing a backlog immediately restores normal cadence.
  const pace = awaitingTests >= 6 ? hour : awaitingTests >= 3 ? hour / 2 : 0;
  if (ended && pace && ended + pace > now && ended + pace > quiet)
    return { state: "review-backlog", earliest: ended + pace, discoveries24h };
  if (quiet > now) return { state: "no-new-work", earliest: quiet, discoveries24h };
  return { state: "ready", discoveries24h };
}

// Pauses, safety stops, leases and user work are shared.
// Only rotate explicitly configured workers. A catalog entry alone grants no work.
export function dispatchOrder(previous?: Lane, enabled: readonly Lane[] = lanes): readonly Lane[] {
  if (
    !enabled.length ||
    new Set(enabled).size !== enabled.length ||
    enabled.some((id) => !lanes.includes(id)) ||
    (previous !== undefined && !lanes.includes(previous))
  )
    throw Error("Invalid improvement lane configuration");
  const start = previous === undefined ? 0 : (enabled.indexOf(previous) + 1) % enabled.length;
  return [...enabled.slice(start), ...enabled.slice(0, start)];
}

// A length stop can increase the NEXT bounded proposal, never a replay of the
// unfinished payload. No setting is carried to a different lane or chat session.
export function discoveryAllowance(
  history: readonly (Trial & { truncated?: number; allowance?: number })[],
  lane: Lane,
  now: number,
  ceiling: number,
) {
  if (!Number.isSafeInteger(ceiling) || ceiling < 1) throw Error("Invalid output ceiling");
  const recent = history
    .filter(
      (r) =>
        (r.lane ?? "glimmer") === lane &&
        r.kind === "discovery" &&
        r.started > now - day &&
        r.started <= now &&
        r.status !== "busy" &&
        r.status !== "running",
    )
    .sort((a, b) => a.started - b.started);
  let allowance = 1400;
  for (const attempt of recent) {
    const previous = attempt.allowance;
    if (previous !== undefined && (!Number.isSafeInteger(previous) || previous < 1))
      throw Error("Invalid prior allowance");
    if (attempt.status === "invalid" && attempt.truncated === 1)
      allowance = Math.min(ceiling, (previous ?? 1400) * 2);
    else if (
      attempt.status === "proposed" ||
      attempt.status === "skip" ||
      attempt.status === "duplicate"
    )
      allowance = Math.max(1400, Math.floor((previous ?? 1400) / 2));
  }
  return Math.min(ceiling, allowance);
}
