// SPDX-License-Identifier: Apache-2.0
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  type ImprovementProgress,
  type ImprovementRun,
  improvementLaneIds,
  improvementLaneSchema,
  improvementRunSchema,
  improvementSchema,
  improvementState,
} from "@scrapyard/protocol";
import { z } from "zod";
import { projectWork, replayIndex, topicIndex } from "./improvement-work.js";

const state = improvementState.catch("unknown");
const run = improvementRunSchema.shape;
const receipt = z.object({
  lane: run.lane,
  started: run.started,
  ended: run.ended.optional(),
  kind: run.kind.catch("other"),
  area: run.area.catch("other"),
  status: state,
  stage: run.stage.catch("other"),
  taskStatus: run.task.catch("other"),
  requests: run.requests,
  tokens: run.tokens,
  cache: run.cache,
  ms: run.ms,
  toolErrors: run.toolErrors,
  truncated: run.truncated,
  roles: z.array(run.roles.element.catch("other")).max(64),
  turns: z.array(run.turns.unwrap().element.strip()).max(32).optional(),
  tools: z.array(run.tools.element.catch("other")).max(64),
  review: run.review,
  integration: run.integration,
  scopeCategory: run.scopeCategory.catch(undefined),
  reason: run.reason.unwrap().catch("other").optional(),
  grade: z
    .object({
      syntax: z.boolean().optional(),
      pinnedBoundary: z.boolean().optional(),
      onlyNamedBody: z.boolean().optional(),
      behaviorTested: z.boolean().optional(),
      behaviorResult: run.behaviorResult,
    })
    .nullish(),
});
const schedule = z.object({
  pending: z.object({ kind: improvementSchema.shape.next.unwrap().catch("other") }).optional(),
  checked: run.started,
  state,
  earliest: improvementSchema.shape.earliest,
  lastSuccess: improvementSchema.shape.lastSuccess,
  remaining: improvementSchema.shape.remaining,
  discoveries24h: improvementSchema.shape.discoveries24h,
  health: improvementSchema.shape.health,
});
const worker = schedule.extend({ lane: improvementLaneSchema.shape.lane });
const summary = schedule.extend({
  topics: topicIndex,
  replays: replayIndex,
  lane: run.lane,
  lanes: z.array(worker).max(improvementLaneIds.length).optional(),
  total: run.requests,
  proposalCount: run.requests,
  controlRuns: run.requests,
  directions: z
    .array(
      z.object({
        area: run.area.catch("other"),
        proposals: run.requests,
        readyForTests: run.requests,
        verified: run.requests,
      }),
    )
    .max(8),
});

class InvalidReceiptData extends Error {}

// The operator chooses a private, read-only source. No client-controlled path,
// execution, unbounded log reads, model prose, URLs or worktree names.
function readObject(file: string): unknown {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw Error("Invalid receipt identity");
    if (stat.size > 131072) throw new InvalidReceiptData("Receipt too large");
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes, 0, stat.size, 0) !== stat.size)
      throw new InvalidReceiptData("Incomplete receipt");
    return JSON.parse(bytes.toString("utf8"));
  } finally {
    closeSync(fd);
  }
}

function readRun(directory: string, name: string, now: number) {
  let data: unknown;
  try {
    data = readObject(join(directory, name));
  } catch (error) {
    // Only content damage is local. Path, permissions and file identity errors
    // invalidate the entire snapshot, including already parsed records.
    if (error instanceof SyntaxError || error instanceof InvalidReceiptData) return;
    throw error;
  }
  const parsed = receipt.safeParse(data);
  if (!parsed.success) return;
  const { grade, taskStatus, ended, scopeCategory, ...safe } = parsed.data;
  if (safe.started !== Number(name.slice(0, 13))) throw Error("Receipt identity mismatch");
  if ((ended ?? safe.started) > now + 60_000 || (ended != null && ended < safe.started)) return;
  const result = grade?.behaviorResult;
  const tested = grade?.behaviorTested;
  if (result && result !== "unknown" && tested !== undefined && tested !== (result !== "not-run"))
    return;
  const run: ImprovementRun = {
    ...safe,
    ended: ended ?? null,
    task: taskStatus,
    ...(safe.status === "scope" && scopeCategory ? { scopeCategory } : {}),
    syntax: grade?.syntax ?? null,
    boundary:
      grade?.pinnedBoundary === undefined || grade.onlyNamedBody === undefined
        ? null
        : grade.pinnedBoundary && grade.onlyNamedBody,
    behavior: tested ?? (result && result !== "unknown" ? result !== "not-run" : null),
    ...(result ? { behaviorResult: result } : {}),
  };
  return { run, raw: data };
}

function publicSchedule(input: z.infer<typeof schedule>, now: number, last = input.checked) {
  const { checked, state, pending, earliest, lastSuccess, remaining, discoveries24h, health } =
    input;
  if (last > now + 60_000 || (lastSuccess && lastSuccess > now + 60_000))
    throw Error("Status clock mismatch");
  return {
    state: now - last > 25 * 60_000 ? ("stale" as const) : state,
    checked,
    ...(pending ? { next: pending.kind } : {}),
    ...(earliest ? { earliest } : {}),
    ...(lastSuccess ? { lastSuccess } : {}),
    ...(discoveries24h !== undefined
      ? { discoveries24h }
      : remaining !== undefined
        ? { remaining }
        : {}),
    ...(health ? { health } : {}),
  };
}

export function readProgress(root: string, now = Date.now()): ImprovementProgress {
  if (!isAbsolute(root) || resolve(root) !== realpathSync(root))
    throw Error("Invalid status directory");
  const status = summary.parse(readObject(join(root, "status.json")));
  const directory = join(root, "runs");
  if (realpathSync(directory) !== directory) throw Error("Invalid receipt directory");
  const recent = readdirSync(directory)
    .filter((name) => /^\d{13}\.json$/.test(name))
    .sort()
    .slice(-20)
    .reverse();
  const entries = recent
    .map((name) => readRun(directory, name, now))
    .filter((run) => run !== undefined);
  const runs = projectWork(entries, status.topics, status.replays);
  const missing = recent.length - runs.length;
  const last = Math.max(status.checked, ...runs.map((r) => r.ended ?? r.started));
  return improvementSchema.parse({
    ...publicSchedule(status, now, last),
    ...(status.lane ? { lane: status.lane } : {}),
    ...(status.lanes
      ? { lanes: status.lanes.map((item) => ({ lane: item.lane, ...publicSchedule(item, now) })) }
      : {}),
    ...(missing ? { missing } : {}),
    total: status.total,
    proposals: status.proposalCount,
    controls: status.controlRuns,
    directions: status.directions,
    runs,
  });
}

// One watcher per Harness, irrespective of the number of phone / IDE connections.
export class ImprovementFeed {
  private subscribers = new Set<() => void>();
  private timer?: NodeJS.Timeout;
  private current: ImprovementProgress | undefined;
  constructor(private readonly root: string) {}
  private read(): ImprovementProgress {
    try {
      return readProgress(this.root);
    } catch {
      return {
        state: "unavailable",
        checked: 0,
        total: 0,
        proposals: 0,
        controls: 0,
        directions: [],
        runs: [],
      };
    }
  }
  snapshot() {
    if (!this.timer || !this.current) this.current = this.read();
    return this.current;
  }
  subscribe(listener: () => void) {
    this.subscribers.add(listener);
    if (!this.timer) {
      this.current = this.read();
      this.timer = setInterval(() => {
        const next = this.read();
        if (JSON.stringify(this.current) === JSON.stringify(next)) return;
        this.current = next;
        for (const notify of this.subscribers) notify();
      }, 5000);
      this.timer.unref();
    }
    return () => {
      this.subscribers.delete(listener);
      if (!this.subscribers.size && this.timer) {
        clearInterval(this.timer);
        delete this.timer;
      }
    };
  }
}
