// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { localFetch } from "../local-network.js";
import type { inspectGateway } from "./gateway-cli.js";

const count = z.number().int().nonnegative();
const outage = z.strictObject({
  detected: count,
  lastHealthy: count.nullable(),
  lastUnhealthy: count,
  recovered: count.nullable(),
});
const heartbeat = z.strictObject({
  checked: count,
  healthyAt: count.nullable(),
  outages: count,
  gaps: count,
  unobservedMs: count,
  latest: outage.nullable(),
});
type Heartbeat = z.infer<typeof heartbeat>;

// A healthy sample brackets recovery. Polls cannot prove the exact beginning
// or end of an outage. Preserve both bounds, including gaps in observation.
export function observeLive(
  previous: Heartbeat | undefined,
  at: number,
  healthy: boolean,
): Heartbeat {
  if (previous && previous.checked > at) throw Error("Heartbeat clock rollback");
  const gap = previous ? at - previous.checked : 0;
  const current: Heartbeat = {
    checked: at,
    healthyAt: previous?.healthyAt ?? null,
    outages: previous?.outages ?? 0,
    gaps: previous?.gaps ?? 0,
    unobservedMs: previous?.unobservedMs ?? 0,
    latest: previous?.latest ?? null,
  };
  if (gap > 3000) {
    current.gaps++;
    current.unobservedMs += gap;
  }
  const open = current.latest?.recovered === null;
  if (healthy) {
    current.healthyAt = at;
    if (current.latest && open) current.latest = { ...current.latest, recovered: at };
  } else if (current.latest && open) current.latest = { ...current.latest, lastUnhealthy: at };
  else {
    current.outages++;
    current.latest = {
      detected: at,
      lastHealthy: current.healthyAt,
      lastUnhealthy: at,
      recovered: null,
    };
  }
  return current;
}

export async function probeLive(port: number) {
  const origin = "http://127.0.0.1:" + port;
  try {
    const response = await localFetch(
      origin + "/healthz",
      { signal: AbortSignal.timeout(850) },
      origin,
    );
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    return z.object({ status: z.literal("alive") }).safeParse(await response.json()).success;
  } catch {
    return false;
  }
}

const schema = z.strictObject({
  started: count,
  last: count,
  port: count,
  hours: count,
  samples: count,
  missed: count,
  failures: count,
  liveFailures: count,
  schedulerFailures: count,
  databaseFailures: count,
  modelFailures: count,
  serviceFailures: count,
  restarts: count,
  previousRestarts: count.nullable(),
  peakBytes: count,
  maxGapMs: count,
  heartbeat: heartbeat.optional(),
  state: z.enum(["observing", "passed", "degraded"]),
});
type State = z.infer<typeof schema>;
type Probe = Awaited<ReturnType<typeof inspectGateway>>;
const minute = 60_000;

export function sample(
  previous: State | undefined,
  at: number,
  port: number,
  hours: number,
  probe: Probe | null,
  live?: Heartbeat,
): State {
  if (!Number.isInteger(hours) || hours < 24 || hours > 72)
    throw Error("Soak duration must be 24 to 72 hours");
  if (previous && (previous.port !== port || previous.hours !== hours || previous.last > at))
    throw Error("Mismatched soak settings or clock rollback");
  if (previous && previous.state !== "observing") return previous;
  const state: State = previous
    ? { ...previous }
    : {
        started: at,
        last: at,
        port,
        hours,
        samples: 0,
        missed: 0,
        failures: 0,
        liveFailures: 0,
        schedulerFailures: 0,
        databaseFailures: 0,
        modelFailures: 0,
        serviceFailures: 0,
        restarts: 0,
        previousRestarts: null,
        peakBytes: 0,
        maxGapMs: 0,
        state: "observing",
      };
  if (live) state.heartbeat = live;
  const gap = at - state.last;
  state.maxGapMs = Math.max(state.maxGapMs, gap);
  state.missed += Math.max(0, Math.round(gap / minute) - 1);
  state.last = at;
  state.samples++;
  const service = probe?.active && probe.enabled && probe.linger && probe.watchdog && probe.restart;
  if (!service) state.serviceFailures++;
  if (!probe?.live || !probe.started) state.liveFailures++;
  if (!probe?.scheduler || !probe.continuous) state.schedulerFailures++;
  if (!probe?.database) state.databaseFailures++;
  if (!probe?.model) state.modelFailures++;
  if (
    !service ||
    !probe?.live ||
    !probe.started ||
    !probe.ready ||
    !probe.continuous ||
    !probe.scheduler ||
    !probe.database ||
    !probe.model ||
    probe.draining
  )
    state.failures++;
  if (probe && probe.restarts !== null) {
    if (state.previousRestarts !== null)
      state.restarts += Math.max(0, probe.restarts - state.previousRestarts);
    state.previousRestarts = probe.restarts;
  }
  state.peakBytes = Math.max(state.peakBytes, probe?.memoryBytes ?? 0);
  if (at - state.started >= hours * 60 * minute)
    state.state =
      state.failures ||
      state.missed ||
      state.restarts ||
      state.heartbeat?.outages ||
      state.heartbeat?.gaps ||
      state.samples < hours * 60 + 1
        ? "degraded"
        : "passed";
  return state;
}

export async function runSoak(
  dir: string,
  port: number,
  hours: number,
  probe: () => Promise<Probe>,
) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if ((await fs.realpath(dir)) !== dir) throw Error("Use a real private observation directory");
  const file = path.join(dir, "status.json");
  const read = async () => {
    try {
      if (!(await fs.lstat(file)).isFile()) throw Error("Unsafe soak report");
      return schema.parse(JSON.parse(await fs.readFile(file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  };
  let state = await read();
  if (state && (state.port !== port || state.hours !== hours || state.last > Date.now()))
    throw Error("Mismatched soak settings or clock rollback");
  const save = async (name: string, value: State | Heartbeat) => {
    const tmp = path.join(dir, randomUUID() + ".tmp");
    await fs.writeFile(tmp, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });
    await fs.rename(tmp, path.join(dir, name));
  };
  let pulse = state?.heartbeat;
  // A switch or crash can happen after persisting an edge and before the minute tick.
  const pulseFile = path.join(dir, "heartbeat.json");
  try {
    const info = await fs.lstat(pulseFile);
    if (!info.isFile() || info.nlink !== 1 || info.size > 16384)
      throw Error("Unsafe heartbeat file");
    const record = heartbeat.parse(JSON.parse(await fs.readFile(pulseFile, "utf8")));
    if (!state || record.checked < state.started) throw Error("Unmatched heartbeat");
    if (!pulse || record.checked > pulse.checked) pulse = record;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (state && !pulse)
    pulse = {
      checked: state.last,
      healthyAt: null,
      outages: 0,
      gaps: 0,
      unobservedMs: 0,
      latest: null,
    };
  let due = state ? state.last + minute : Date.now();
  let pending: Promise<Probe | null> | undefined;
  let result: Probe | null | undefined;
  let sampledAt = 0;
  while (!state || state.state === "observing") {
    const started = Date.now();
    if (!pending && started >= due) {
      sampledAt = started;
      pending = probe().catch(() => null);
      pending.then((value) => {
        result = value;
      });
    }
    const alive = await probeLive(port);
    const nextPulse = observeLive(pulse, Date.now(), alive);
    const edge =
      nextPulse.outages !== (pulse?.outages ?? 0) ||
      nextPulse.latest?.recovered !== pulse?.latest?.recovered;
    const missed = nextPulse.gaps !== (pulse?.gaps ?? 0);
    pulse = nextPulse;
    // Persist the first minute record before its companion heartbeat.
    if (!state && pending) result = await pending;
    if (result !== undefined) {
      const next = sample(state, sampledAt, port, hours, result, pulse);
      if (
        !result ||
        next.failures > (state?.failures ?? 0) ||
        next.missed > (state?.missed ?? 0) ||
        next.restarts > (state?.restarts ?? 0)
      )
        await save("incident-" + sampledAt + ".json", next);
      if (
        next.last - next.started >= 24 * 3600000 &&
        (!state || state.last - state.started < 24 * 3600000)
      )
        await save("24h.json", next);
      await save("status.json", next);
      state = next;
      due = sampledAt + minute;
      pending = undefined;
      result = undefined;
    }
    if (edge || missed) {
      await save("heartbeat.json", pulse);
      await save("edge-" + pulse.checked + ".json", pulse);
    }
    if (state?.state === "observing")
      await delay(
        Math.max(0, Math.min(1000 - (Date.now() - started), pending ? 1000 : due - Date.now())),
      );
  }
  console.log(JSON.stringify(state));
}
