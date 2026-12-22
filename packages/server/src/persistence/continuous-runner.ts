import { promises as fs } from "node:fs";
import path from "node:path";
import type { Session } from "@scrapyard/protocol";
import type { MultiAgentScheduler } from "../agents/multi-agent.js";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import { sessionBranchName } from "../git-workflow/service.js";
import type { MetaHarness } from "../meta-harness.js";
import type { EventStore } from "../store/event-store.js";

export type ContinuousRunnerOptions = {
  intervalMs: number;
  onError: (error: unknown) => void;
  metaHarness?: MetaHarness;
  evolutionIntervalMs?: number;
  maxConcurrentSessions?: number;
  backend?: GitWorktreeBackend;
  worktreeRetentionMs?: number;
  terminalLogsDir?: string;
};

/**
 * 24/7 concurrent multi-session supervisor:
 * - recovers expired agent run leases
 * - dispatches ready sessions concurrently up to `maxConcurrentSessions` (no head-of-line blocking)
 * - runs periodic Meta-Harness autonomous evolution scans
 * - garbage-collects stale COMPLETED/FAILED worktrees and old terminal logs
 */
export class ContinuousRunner {
  private timer: NodeJS.Timeout | null = null;
  private scanning = false;
  private progressAt = performance.now();
  private scanFailed = false;

  responsive(now = performance.now()) {
    return !this.stopped && now - this.progressAt <= Math.max(60_000, this.options.intervalMs * 3);
  }

  healthy() {
    return this.responsive() && !this.scanFailed && this.timer !== null;
  }
  private stopped = false;
  private lastEvolutionAt = 0;
  private lastCleanupAt = 0;
  private readonly inFlightSessions = new Map<string, Promise<void>>();

  constructor(
    private readonly store: EventStore,
    private readonly multiAgent: MultiAgentScheduler,
    private readonly options: ContinuousRunnerOptions,
  ) {}

  start(): void {
    if (this.timer) {
      return;
    }
    this.stopped = false;
    this.progressAt = performance.now();
    void this.tick({ awaitJobs: false });
    this.timer = setInterval(() => {
      void this.tick({ awaitJobs: false });
    }, this.options.intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    while (this.scanning) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    if (this.inFlightSessions.size > 0) {
      await Promise.allSettled([...this.inFlightSessions.values()]);
    }
  }

  activeSessionIds(): string[] {
    return [...this.inFlightSessions.keys()];
  }

  async tick(options: { awaitJobs?: boolean } = {}): Promise<void> {
    const awaitJobs = options.awaitJobs ?? true;
    if (this.scanning || this.stopped) {
      return;
    }
    this.scanning = true;
    const dispatched: Promise<void>[] = [];
    try {
      // Recover owners first. Their verified children must not be failed
      // merely because both leases expired at the same instant.
      const expired = this.store.listExpiredAgentRuns();
      for (const run of expired.sort(
        (a, b) => Number(b.role === "orchestrator") - Number(a.role === "orchestrator"),
      )) {
        if (this.stopped) return;
        let proof: { seq: number; sha: string } | undefined;
        if (this.store.pendingTaskEffect(run.id)?.eventType === "TASK_COMMIT_INTENT") {
          try {
            proof = await this.multiAgent.inspectExpiredCommit(run.id, run.sessionId);
          } catch (error) {
            this.options.onError(error);
          }
        }
        this.store.recoverExpiredAgentRun(run.id, proof);
        this.progressAt = performance.now();
      }
      const maxConcurrent = this.options.maxConcurrentSessions ?? 4;
      const sessions = this.store.listSessions().filter(isRunnableSession);
      for (const session of sessions) {
        if (this.stopped) {
          break;
        }
        if (this.inFlightSessions.has(session.id)) {
          continue;
        }
        if (this.inFlightSessions.size >= maxConcurrent) {
          break;
        }
        if (!this.store.nextReadyTaskId(session.id) || this.store.isSessionPaused(session.id)) {
          continue;
        }
        const job = this.multiAgent
          .executeReadyTasks(session.id)
          .then(() => undefined)
          .catch((error) => {
            this.options.onError(error);
          })
          .finally(() => {
            this.inFlightSessions.delete(session.id);
          });
        this.inFlightSessions.set(session.id, job);
        dispatched.push(job);
      }
      this.scanFailed = false;
      this.progressAt = performance.now();
      if (awaitJobs && dispatched.length > 0) {
        await Promise.allSettled(dispatched);
      }

      if (
        this.options.metaHarness &&
        this.options.evolutionIntervalMs !== undefined &&
        Date.now() - this.lastEvolutionAt >= this.options.evolutionIntervalMs
      ) {
        this.lastEvolutionAt = Date.now();
        for (const session of this.store.listSessions()) {
          if (this.stopped) break;
          this.progressAt = performance.now();
          if (session.status === "RUNNING" && session.plan) {
            try {
              await this.options.metaHarness.analyzeAndEvolve(session);
            } catch (error) {
              this.options.onError(error);
            }
          }
        }
      }

      const retentionMs = this.options.worktreeRetentionMs;
      if (
        !this.stopped &&
        this.options.backend &&
        retentionMs !== undefined &&
        Date.now() - this.lastCleanupAt >= Math.min(retentionMs, 60_000)
      ) {
        this.lastCleanupAt = Date.now();
        await this.runDiskGc(retentionMs);
      }
    } catch (error) {
      this.scanFailed = true;
      this.options.onError(error);
    } finally {
      this.progressAt = performance.now();
      this.scanning = false;
    }
  }

  async runDiskGc(retentionMs = this.options.worktreeRetentionMs ?? 86_400_000): Promise<{
    removedWorktrees: string[];
    removedLogs: number;
  }> {
    const removedWorktrees: string[] = [];
    let removedLogs = 0;
    const cutoff = Date.now() - retentionMs;

    if (this.options.backend) {
      for (const session of this.store.listSessions()) {
        if (
          (session.status !== "COMPLETED" && session.status !== "FAILED") ||
          session.updatedAt > cutoff ||
          this.inFlightSessions.has(session.id)
        ) {
          continue;
        }
        // Manual cleanup remains available after the dispatch loop has stopped.
        this.progressAt = performance.now();
        const exists = await fs
          .stat(session.worktreePath)
          .then(() => true)
          .catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
            return false;
          });
        if (!exists) {
          continue;
        }
        await this.options.backend.removeWorktree(session.repoPath, session.worktreePath);
        await this.options.backend.removeBranch(session.repoPath, sessionBranchName(session.id));
        this.store.appendEvent(
          session.id,
          this.store.getOrchestratorRunId(session.id),
          "WORKTREE_GC",
          { worktreePath: session.worktreePath, retentionMs },
        );
        removedWorktrees.push(session.id);
      }
    }

    if (this.options.terminalLogsDir) {
      try {
        const entries = await fs.readdir(this.options.terminalLogsDir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isFile()) {
            continue;
          }
          const fullPath = path.join(this.options.terminalLogsDir, entry.name);
          const stat = await fs.stat(fullPath).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
            return null;
          });
          if (stat && stat.mtimeMs <= cutoff) {
            await fs.rm(fullPath, { force: true });
            removedLogs += 1;
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }

    return { removedWorktrees, removedLogs };
  }
}

function isRunnableSession(session: Session): boolean {
  return session.workflowMode === "ACT" && session.status === "RUNNING" && session.plan !== null;
}
