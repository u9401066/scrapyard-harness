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
