// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { inspectGateway } from "./gateway-cli.js";

const count = z.number().int().nonnegative();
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
      state.failures || state.missed || state.restarts || state.samples < hours * 60 + 1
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
  while (!state || state.state === "observing") {
    if (state) await delay(Math.max(0, state.last + minute - Date.now()));
    const now = Date.now();
    const result = await probe().catch(() => null);
    const next = sample(state, now, port, hours, result);
    const save = async (name: string) => {
      const tmp = path.join(dir, randomUUID() + ".tmp");
      await fs.writeFile(tmp, JSON.stringify(next) + "\n", { flag: "wx", mode: 0o600 });
      await fs.rename(tmp, path.join(dir, name));
    };
    if (
      !result ||
      next.failures > (state?.failures ?? 0) ||
      next.missed > (state?.missed ?? 0) ||
      next.restarts > (state?.restarts ?? 0)
    )
      await save(`incident-${now}.json`);
    if (
      next.last - next.started >= 24 * 3600000 &&
      (!state || state.last - state.started < 24 * 3600000)
    )
      await save("24h.json");
    await save("status.json");
    state = next;
  }
  console.log(JSON.stringify(state));
}
