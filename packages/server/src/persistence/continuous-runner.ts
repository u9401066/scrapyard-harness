import type { Session } from "@scrapyard/protocol";
import type { MultiAgentScheduler } from "../agents/multi-agent.js";
import type { MetaHarness } from "../meta-harness.js";
import type { EventStore } from "../store/event-store.js";

export type ContinuousRunnerOptions = {
  intervalMs: number;
  onError: (error: unknown) => void;
  metaHarness?: MetaHarness;
  evolutionIntervalMs?: number;
};

export class ContinuousRunner {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  private lastEvolutionAt = 0;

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
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.options.intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    while (this.running) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  async tick(): Promise<void> {
    if (this.running || this.stopped) {
      return;
    }
    this.running = true;
    try {
      for (const run of this.store.listExpiredAgentRuns()) {
        this.store.recoverExpiredAgentRun(run.id);
      }
      const sessions = this.store.listSessions().filter(isRunnableSession);
      for (const session of sessions) {
        if (this.store.listTasks(session.id).some((task) => task.status === "PENDING")) {
          await this.multiAgent.executeReadyTasks(session.id);
        }
      }
      if (
        this.options.metaHarness &&
        this.options.evolutionIntervalMs !== undefined &&
        Date.now() - this.lastEvolutionAt >= this.options.evolutionIntervalMs
      ) {
        this.lastEvolutionAt = Date.now();
        for (const session of this.store.listSessions()) {
          if (session.status === "RUNNING" && session.plan) {
            try {
              await this.options.metaHarness.analyzeAndEvolve(session);
            } catch (error) {
              this.options.onError(error);
            }
          }
        }
      }
    } catch (error) {
      this.options.onError(error);
    } finally {
      this.running = false;
    }
  }
}

function isRunnableSession(session: Session): boolean {
  return session.workflowMode === "ACT" && session.status === "RUNNING" && session.plan !== null;
}
