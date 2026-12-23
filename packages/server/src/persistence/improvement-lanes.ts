// SPDX-License-Identifier: Apache-2.0
// The local supervisor owns one exclusive queue. Only discovery admission is per lane.
export const lanes = ["glimmer", "inkling"] as const;
export type Lane = (typeof lanes)[number];
export const dailyDiscoveries = 36;
const hour = 3600000;
const day = 24 * hour;

interface Trial {
  lane?: Lane;
  kind: string;
  status: string;
  started: number;
  ended?: number;
}

export function discoveryWindow(history: readonly Trial[], lane: Lane, now: number) {
  // The original worker only ran Glimmer. Count legacy usage without rewriting receipts.
  const scans = history
    .filter(
      (r) =>
        (r.lane === undefined ? "glimmer" : r.lane) === lane &&
        r.kind === "discovery" &&
        r.status !== "busy" &&
        r.started > now - day,
    )
    .sort((a, b) => a.started - b.started);
  const last = scans.slice(-3);
  const ended = last.at(-1)?.ended;
  const remaining = Math.max(0, dailyDiscoveries - scans.length);
  const expired = scans.at(-dailyDiscoveries);
  const resume = expired ? expired.started + day : 0;
  const repeated = (statuses: string[]) =>
    last.length === 3 && last.every((r) => statuses.includes(r.status));
  if (
    ended &&
    ended + hour > now &&
    repeated(["unavailable", "timeout", "worker-error", "invalid"])
  )
    return { state: "discovery-backoff", earliest: Math.max(ended + hour, resume), remaining };
  if (!remaining) return { state: "daily-cap", earliest: resume, remaining };
  if (ended && ended + hour / 2 > now && repeated(["duplicate", "skip", "invalid"]))
    return { state: "no-new-work", earliest: ended + hour / 2, remaining };
  return { state: "ready", remaining };
}

// Pauses, safety stops, leases and user work are shared. A full discovery
// budget never prevents the other model's open proposal from being tested.
export function dispatchOrder(previous?: Lane): readonly Lane[] {
  return previous === "inkling" ? lanes : ["inkling", "glimmer"];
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
