import type { QueuedPrompt, SessionControlState, ThinkingLevel } from "@scrapyard/protocol";
import type { DeltaBus } from "../http/delta-bus.js";
import { readThinking, watchdogLimit } from "../model/thinking.js";
import type { EventStore } from "../store/event-store.js";

const THINKING_ORDER: readonly ThinkingLevel[] = ["off", "low", "medium", "high", "max"];

type RuntimeControl = {
  paused: boolean;
  thinkingLevel: ThinkingLevel;
  thinkingBudgetBoostChars: number;
  answerNowRequested: boolean;
  answerNowNote: string | null;
  ultracode: boolean;
  pauseWaiters: Set<() => void>;
  stepAborts: Set<AbortController>;
};

/**
 * Runtime & durable user control plane for active coding sessions:
 * - cooperative pause / continue (freezes cleanly at safe step boundaries without losing work)
 * - follow-up prompt queue (FIFO SQLite-backed non-interrupting follow-up prompts)
 * - thinking level (`off | low | medium | high | max`) + `moreThinking` booster
 * - `answerNow` (立刻回答: interrupts runaway thinking mid-step and forces immediate synthesis)
 * - `ultracode` (full-power thorough + max thinking + extra repair + best-of-N preset)
 */
export class SessionControlService {
  private readonly states = new Map<string, RuntimeControl>();

  constructor(
    private readonly store: EventStore,
    private readonly deltaBus: DeltaBus,
    private readonly maxChars = 12_000,
  ) {}

  isPaused(id: string) {
    return this.states.get(id)?.paused ?? this.store.isSessionPaused(id);
  }

  getState(sessionId: string): SessionControlState {
    this.store.getConversation(sessionId);
    const runtime = this.ensure(sessionId);
    const queuedCount = this.store.listQueuedPrompts(sessionId, true).length;
    return {
      sessionId,
      paused: runtime.paused,
      thinkingLevel: runtime.thinkingLevel,
      thinkingBudgetBoostChars: runtime.thinkingBudgetBoostChars,
      answerNowRequested: runtime.answerNowRequested,
      ultracode: runtime.ultracode,
      queuedCount,
    };
  }

  pause(sessionId: string, reason?: string): SessionControlState {
    this.store.getSession(sessionId);
    const runtime = this.ensure(sessionId);
    if (!runtime.paused) {
      runtime.paused = true;
      const runId = this.store.getOrchestratorRunId(sessionId);
      this.store.appendEvent(sessionId, runId, "SESSION_PAUSED", {
        ...(reason ? { reason } : {}),
      });
      this.deltaBus.publish({
        sessionId,
        agentRunId: runId,
        kind: "reasoning.assist",
        chunk: reason ? `Session paused: ${reason}` : "Session paused by user.",
        meta: { control: "pause" },
        timestamp: Date.now(),
      });
    }
    return this.getState(sessionId);
  }

  resume(sessionId: string, emitEvent = true): { state: SessionControlState; wasPaused: boolean } {
    this.store.getSession(sessionId);
    const runtime = this.ensure(sessionId);
    const wasPaused = runtime.paused;
    runtime.paused = false;
    for (const wake of runtime.pauseWaiters) {
      wake();
    }
    runtime.pauseWaiters.clear();
    if (wasPaused && emitEvent) {
      const runId = this.store.getOrchestratorRunId(sessionId);
      this.store.appendEvent(sessionId, runId, "SESSION_RESUMED", {});
      this.deltaBus.publish({
        sessionId,
        agentRunId: runId,
        kind: "reasoning.assist",
        chunk: "Session resumed by user.",
        meta: { control: "continue" },
        timestamp: Date.now(),
      });
    }
    return { state: this.getState(sessionId), wasPaused };
  }

  async waitIfPaused(sessionId: string, signal?: AbortSignal): Promise<void> {
    const runtime = this.ensure(sessionId);
    while (runtime.paused) {
      if (signal?.aborted) {
        throw new Error("session execution aborted while paused");
      }
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          signal?.removeEventListener("abort", onAbort);
          runtime.pauseWaiters.delete(wake);
          resolve();
        };
        const onAbort = () => {
          runtime.pauseWaiters.delete(wake);
          reject(new Error("session execution aborted while paused"));
        };
        runtime.pauseWaiters.add(wake);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
  }

  setThinkingLevel(sessionId: string, level: ThinkingLevel): SessionControlState {
    this.store.getConversation(sessionId);
    const runtime = this.ensure(sessionId);
    const previous = runtime.thinkingLevel;
    const runId = this.store.getOrchestratorRunId(sessionId);
    this.store.appendEvent(sessionId, runId, "THINKING_UPDATED", {
      previous,
      level,
      boostChars: 0,
      ultracode: false,
    });
    runtime.thinkingLevel = level;
    runtime.thinkingBudgetBoostChars = 0;
    runtime.ultracode = false;
    this.deltaBus.publish({
      sessionId,
      agentRunId: runId,
      kind: "reasoning.assist",
      chunk: `Thinking level set to ${level} (budget ${this.effectiveReasoningBudget(sessionId)} chars).`,
      meta: { control: "thinking_level", level },
      timestamp: Date.now(),
    });
    return this.getState(sessionId);
  }

  moreThinking(sessionId: string, note?: string): SessionControlState {
    const conversation = this.store.getConversation(sessionId);
    const runtime = this.ensure(sessionId);
    const currentIndex = THINKING_ORDER.indexOf(runtime.thinkingLevel);
    const nextLevel =
      THINKING_ORDER[Math.min(THINKING_ORDER.length - 1, currentIndex + 1)] ?? "max";
    const previous = runtime.thinkingLevel;
    const boostChars = Math.min(64_000, runtime.thinkingBudgetBoostChars + 8_000);
    const runId = this.store.getOrchestratorRunId(sessionId);
    this.store.appendEvent(sessionId, runId, "THINKING_UPDATED", {
      action: "more_thinking",
      previous,
      level: nextLevel,
      boostChars,
      ultracode: runtime.ultracode,
      ...(note ? { note } : {}),
    });
    runtime.thinkingLevel = nextLevel;
    runtime.thinkingBudgetBoostChars = boostChars;
    const nudge = note
      ? `[More Thinking] Increase analysis depth (${nextLevel}): ${note}`
      : `[More Thinking] Take extra thinking budget (${nextLevel}) to double-check edge cases, invariants, and root causes before acting.`;
    if (conversation.executionMode !== "CHAT_ONLY")
      this.store.appendSteering(sessionId, "SYSTEM", nudge);
    this.deltaBus.publish({
      sessionId,
      agentRunId: runId,
      kind: "reasoning.assist",
      chunk: `More Thinking boosted: ${previous} -> ${nextLevel} (boost ${boostChars} chars).`,
      meta: { control: "more_thinking", level: nextLevel },
      timestamp: Date.now(),
    });
    return this.getState(sessionId);
  }

  requestAnswerNow(sessionId: string, note?: string): SessionControlState {
    this.store.getSession(sessionId);
    const runtime = this.ensure(sessionId);
    runtime.answerNowRequested = true;
    runtime.answerNowNote = note?.trim() || null;
    // Unpause if paused so immediate answer can proceed cleanly.
    if (runtime.paused) {
      this.resume(sessionId, false);
    }
    // Interrupt any currently streaming thinking step cleanly so the model immediately synthesizes.
    for (const controller of runtime.stepAborts) {
      controller.abort("answer_now");
    }
    const runId = this.store.getOrchestratorRunId(sessionId);
    this.store.appendEvent(sessionId, runId, "ANSWER_NOW_REQUESTED", {
      ...(note ? { note } : {}),
    });
    this.deltaBus.publish({
      sessionId,
      agentRunId: runId,
      kind: "reasoning.assist",
      chunk: "Answer Now requested: finalizing immediately with current evidence.",
      meta: { control: "answer_now" },
      timestamp: Date.now(),
    });
    return this.getState(sessionId);
  }

  consumeAnswerNow(sessionId: string): { requested: boolean; note: string | null } {
    const runtime = this.ensure(sessionId);
    const requested = runtime.answerNowRequested;
    const note = runtime.answerNowNote;
    runtime.answerNowRequested = false;
    runtime.answerNowNote = null;
    return { requested, note };
  }

  isAnswerNowPending(sessionId: string): boolean {
    return this.ensure(sessionId).answerNowRequested;
  }

  setUltracode(sessionId: string, enabled = true): SessionControlState {
    this.store.getSession(sessionId);
    const runtime = this.ensure(sessionId);
    const thinkingLevel = enabled ? "max" : "medium";
    const boostChars = enabled ? Math.max(runtime.thinkingBudgetBoostChars, 16000) : 0;
    const runId = this.store.getOrchestratorRunId(sessionId);
    this.store.appendEvent(sessionId, runId, "ULTRACODE_ENABLED", {
      enabled,
      thinkingLevel,
      boostChars,
    });
    runtime.ultracode = enabled;
    runtime.thinkingLevel = thinkingLevel;
    runtime.thinkingBudgetBoostChars = boostChars;
    this.deltaBus.publish({
      sessionId,
      agentRunId: runId,
      kind: "reasoning.assist",
      chunk: enabled
        ? "UltraCode enabled: thorough Best-of-N + max thinking + extended self-repair."
        : "UltraCode disabled: returning to default profile.",
      meta: { control: "ultracode", enabled },
      timestamp: Date.now(),
    });
    return this.getState(sessionId);
  }

  effectiveReasoningBudget(sessionId: string, baseMaxChars = this.maxChars): number {
    const runtime = this.ensure(sessionId);
    return watchdogLimit(
      { level: runtime.thinkingLevel, boostChars: runtime.thinkingBudgetBoostChars },
      Math.min(baseMaxChars, this.maxChars),
    );
  }

  registerStepAbort(sessionId: string, controller: AbortController): () => void {
    const runtime = this.ensure(sessionId);
    runtime.stepAborts.add(controller);
    return () => {
      runtime.stepAborts.delete(controller);
    };
  }

  enqueue(
    sessionId: string,
    content: string,
    sourceClient: "OPEN_WEBUI" | "WEB" | "VSCODE" | "SYSTEM" = "SYSTEM",
  ): QueuedPrompt {
    this.store.getSession(sessionId);
    return this.store.enqueuePrompt(sessionId, sourceClient, content);
  }

  listQueue(sessionId: string, onlyQueued = true): QueuedPrompt[] {
    this.store.getSession(sessionId);
    return this.store.listQueuedPrompts(sessionId, onlyQueued);
  }

  clearQueue(sessionId: string): { cleared: number } {
    this.store.getSession(sessionId);
    return { cleared: this.store.clearQueuedPrompts(sessionId) };
  }

  private ensure(sessionId: string): RuntimeControl {
    let runtime = this.states.get(sessionId);
    if (!runtime) {
      const thinking = readThinking(this.store, sessionId);
      runtime = {
        paused: this.store.isSessionPaused(sessionId),
        thinkingLevel: thinking.level,
        thinkingBudgetBoostChars: thinking.boostChars,
        answerNowRequested: false,
        answerNowNote: null,
        ultracode: thinking.ultracode,
        pauseWaiters: new Set(),
        stepAborts: new Set(),
      };
      this.states.set(sessionId, runtime);
    }
    return runtime;
  }
}
