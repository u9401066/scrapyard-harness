// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import type { Settings } from "../config.js";
import { localFetch } from "../local-network.js";
import type { Services } from "../services.js";
import type { ContinuousRunner } from "./continuous-runner.js";

export async function probeLocalModel(settings: Settings) {
  try {
    const response = await localFetch(settings.modelBaseUrl.replace(/\/$/, "") + "/models", {
      signal: AbortSignal.timeout(2500),
      headers: { authorization: `Bearer ${settings.modelApiKey}` },
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return false;
    }
    const reader = response.body.getReader();
    const pieces: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 256 * 1024) {
        await reader.cancel();
        return false;
      }
      pieces.push(value);
    }
    const body = JSON.parse(Buffer.concat(pieces).toString("utf8"));
    return (
      Array.isArray(body?.data) &&
      body.data.some((entry: { id?: unknown } | null) => entry?.id === settings.modelName)
    );
  } catch {
    // Fail closed. Never echo the model URL, a response body, or a transport error.
    return false;
  }
}

export class GatewayHealth {
  private started = false;
  private stopping?: Promise<void>;
  private cached?: { until: number; result: Promise<boolean> };
  constructor(
    private services: Services,
    private runner: ContinuousRunner | null,
    private probe: () => Promise<boolean>,
    private reportFailure: (error: Error) => void = (error) => {
      throw error;
    },
  ) {}

  start() {
    if (this.stopping || this.started) return;
    this.services.goals?.resumeOptionDeadlines(this.reportFailure);
    this.runner?.start();
    this.started = true;
  }

  get draining() {
    return !!this.stopping;
  }
  get startup() {
    return this.started && !this.draining;
  }
  get responsive() {
    return !this.draining && (!this.runner || this.runner.responsive());
  }

  async readiness() {
    let database = false;
    try {
      const db = this.services.store.database;
      db.prepare("SELECT id FROM tasks LIMIT 1").get();
      database = db.prepare("PRAGMA query_only").get()?.query_only === 0;
    } catch {
      database = false;
    }
    const now = performance.now();
    if (this.startup && database && (!this.cached || now >= this.cached.until)) {
      this.cached = { until: now + 10000, result: this.probe().catch(() => false) };
    }
    const model = this.startup && database && (await (this.cached?.result ?? false));
    const scheduler = this.runner?.healthy() ?? true;
    const ready = database && scheduler && model && this.startup;
    return {
      status: ready ? "ready" : "unavailable",
      checks: { database, scheduler, model, draining: this.draining, continuous: !!this.runner },
    };
  }

  drain() {
    if (!this.stopping) this.services.goals?.suspendOptionWaits();
    this.stopping ??= Promise.all([this.services.multiAgent.drain(), this.runner?.stop()]).then(
      () => undefined,
    );
    return this.stopping;
  }
}

// The event loop and queue have to make progress. An inference outage alone
// must never cause a restart loop. Use only the supervisor's notification socket.
export function systemdWatchdog(health: GatewayHealth, failed: () => void, env = process.env) {
  const interval = Number(env.WATCHDOG_USEC) / 1000;
  const socket = env.NOTIFY_SOCKET;
  if (
    !socket ||
    !Number.isFinite(interval) ||
    interval < 300 ||
    (env.WATCHDOG_PID && Number(env.WATCHDOG_PID) !== process.pid)
  )
    return () => {};
  let pending = false;
  const ping = () => {
    if (pending || !health.responsive) return;
    pending = true;
    execFile(
      "/usr/bin/systemd-notify",
      ["WATCHDOG=1"],
      {
        env: { NOTIFY_SOCKET: socket },
        timeout: Math.min(2000, Math.floor(interval / 3)),
      },
      (error) => {
        pending = false;
        if (error) failed();
      },
    );
  };
  ping();
  const timer = setInterval(ping, Math.min(30000, Math.floor(interval / 3)));
  timer.unref();
  return () => clearInterval(timer);
}
