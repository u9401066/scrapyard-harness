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
  improvementRunSchema,
  improvementSchema,
  improvementState,
} from "@scrapyard/protocol";
import { z } from "zod";

const state = improvementState.catch("unknown");
const run = improvementRunSchema.shape;
const receipt = z.object({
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
  grade: z
    .object({
      syntax: z.boolean().optional(),
      pinnedBoundary: z.boolean().optional(),
      onlyNamedBody: z.boolean().optional(),
      behaviorTested: z.boolean().optional(),
    })
    .nullish(),
});
const summary = z.object({
  pending: z.object({ kind: improvementSchema.shape.next.unwrap().catch("other") }).optional(),
  checked: run.started,
  state,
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

// The operator chooses a private, read-only source. No client-controlled path,
// execution, unbounded log reads, model prose, URLs or worktree names.
function readObject(file: string): unknown {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 131072 || stat.nlink !== 1) throw Error("Invalid receipt");
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes, 0, stat.size, 0) !== stat.size) throw Error("Incomplete receipt");
    return JSON.parse(bytes.toString("utf8"));
  } finally {
    closeSync(fd);
  }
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
  const runs = recent.map((name) => {
    const { grade, taskStatus, ended, ...safe } = receipt.parse(readObject(join(directory, name)));
    if (
      safe.started !== Number(name.slice(0, 13)) ||
      (ended !== undefined && ended !== null && ended < safe.started)
    )
      throw Error("Receipt clock mismatch");
    return {
      ...safe,
      ended: ended ?? null,
      task: taskStatus,
      syntax: grade?.syntax ?? null,
      boundary:
        grade?.pinnedBoundary === undefined || grade.onlyNamedBody === undefined
          ? null
          : grade.pinnedBoundary && grade.onlyNamedBody,
      behavior: grade?.behaviorTested ?? null,
    };
  });
  const last = Math.max(status.checked, ...runs.map((r) => r.ended ?? r.started));
  if (last > now + 60000) throw Error("Status clock mismatch");
  return improvementSchema.parse({
    state: now - last > 25 * 60_000 ? "stale" : status.state,
    ...(status.pending ? { next: status.pending.kind } : {}),
    checked: status.checked,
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
