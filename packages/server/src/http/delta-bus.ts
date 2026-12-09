import type { StreamDelta } from "@scrapyard/protocol";

export type DeltaListener = (delta: StreamDelta) => void;

const MAX_RECENT_PER_SESSION = 120;

/**
 * Ephemeral real-time delta PubSub (separate from durable SQLite EventStore):
 * streams high-frequency reasoning tokens, assistant text chunks, live terminal
 * stdout/stderr output, and reasoning-assist interventions to WS, /monitor, and ACP
 * without bloating append-only audit logs.
 */
export class DeltaBus {
  private readonly sessionListeners = new Map<string, Set<DeltaListener>>();
  private readonly globalListeners = new Set<DeltaListener>();
  private readonly recentBySession = new Map<string, StreamDelta[]>();

  publish(delta: StreamDelta): void {
    const buffer = this.recentBySession.get(delta.sessionId) ?? [];
    buffer.push(delta);
    if (buffer.length > MAX_RECENT_PER_SESSION) {
      buffer.splice(0, buffer.length - MAX_RECENT_PER_SESSION);
    }
    this.recentBySession.set(delta.sessionId, buffer);

    const listeners = this.sessionListeners.get(delta.sessionId);
    if (listeners) {
      for (const listener of listeners) {
        try {
          listener(delta);
        } catch {
          // Subscriber failures must not interrupt active execution streams.
        }
      }
    }
    for (const listener of this.globalListeners) {
      try {
        listener(delta);
      } catch {
        // Subscriber failures must not interrupt active execution streams.
      }
    }
  }

  subscribe(sessionId: string, listener: DeltaListener): () => void {
    let set = this.sessionListeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.sessionListeners.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set?.size === 0) {
        this.sessionListeners.delete(sessionId);
      }
    };
  }

  subscribeAll(listener: DeltaListener): () => void {
    this.globalListeners.add(listener);
    return () => {
      this.globalListeners.delete(listener);
    };
  }

  recent(sessionId: string, limit = 60): StreamDelta[] {
    const buffer = this.recentBySession.get(sessionId) ?? [];
    return buffer.slice(-Math.max(1, limit));
  }

  clear(sessionId: string): void {
    this.recentBySession.delete(sessionId);
  }
}
