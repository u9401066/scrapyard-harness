// SPDX-License-Identifier: Apache-2.0
import type { ToolObservation } from "@scrapyard/kernel";
import type { ToolScope } from "@scrapyard/plugins";
import type { OpenAICompatibleAgentModel } from "../model/openai-agent.js";
import type { EventStore } from "../store/event-store.js";
import { projectEvidenceOutput, readEvidence } from "./evidence.js";
import { VisibleInputIndex } from "./input-refinement.js";
import type { ObservationMemory } from "./memory.js";
import type { SummarySource, SummaryStatus, SummaryWorker } from "./summary-worker.js";

type Candidate = SummarySource & { uri: string };
// Collect supplementary lines for review, leaving the first-stage quotations
// untouched. Only return an exact span within the retained representation.
function detail(obs: ToolObservation, existing: string) {
  const output = projectEvidenceOutput(obs);
  const text = typeof output === "string" ? output : JSON.stringify(output);
  if (!text || text.length < 800) return;
  const candidates = text
    .split(/\r?\n/u)
    .map((l) => l.trim())
    .filter((l) => l.length >= 6 && l.length <= 500 && !existing.includes(l));
  return candidates.find((l) => /\d|[:：=]/u.test(l)) ?? candidates[0];
}

export class RunReview {
  private readonly worker: SummaryWorker;
  private release: () => void;
  private sources: Candidate[] = [];
  private generation = 0;
  private seen = 0;
  private closed = false;
  private used = 0;
  private applied = -1;
  private readonly version: number;
  private status: SummaryStatus | undefined;

  constructor(
    private readonly store: EventStore,
    private readonly scope: ToolScope,
    model: OpenAICompatibleAgentModel,
    available: (tokens: number) => boolean,
    signal?: AbortSignal,
    reviewModel?: string,
  ) {
    this.version = store.contextPolicy(scope.sessionId).version;
    this.worker = model.createReviewWorker({
      ...(reviewModel ? { reviewModel } : {}),
      onStatus: (status) => this.record(status),
      authorize: (amount) =>
        !this.closed &&
        this.current() &&
        this.sources.every((s) => this.allowed(s)) &&
        available(amount),
    });
    const abort = () => this.close();
    const unsubscribe = store.subscribe(scope.sessionId, (event) => {
      if (
        event.eventType === "CONTEXT_POLICY_CHANGED" ||
        event.eventType === "INTEGRATION_ACCESS_CHANGED"
      )
        abort();
    });
    this.release = () => {
      unsubscribe();
      signal?.removeEventListener("abort", abort);
    };
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  }
  private current() {
    const policy = this.store.contextPolicy(this.scope.sessionId);
    return policy.version === this.version && policy.review === true;
  }
  private record(status: SummaryStatus) {
    if (
      this.closed &&
      status.state === "cancelled" &&
      (!this.status || !["selecting", "reviewing"].includes(this.status.state))
    )
      return;
    this.status = status;
    this.store.appendEvent(this.scope.sessionId, this.scope.agentRunId, "CONTEXT_SUMMARY_STATUS", {
      ...status,
      used: this.used,
    });
  }
  private allowed(source: Candidate) {
    try {
      const result = readEvidence(this.store, this.scope, {
        path: source.uri,
        query: source.finding.slice(0, 180).replace(/[\uD800-\uDBFF]$/u, ""),
        limit: 512,
      });
      return "content" in result && result.content.startsWith(source.finding);
    } catch {
      return false;
    }
  }
  prepare(raw: ToolObservation[], memory: ObservationMemory) {
    if (this.closed || !this.current() || this.generation >= 2 || raw.length === this.seen) return;
    if (this.status && ["selecting", "reviewing"].includes(this.status.state)) return;
    if (
      this.status &&
      this.applied !== this.generation &&
      ["accepted", "rewritten"].includes(this.status.state)
    )
      return;
    const items: Candidate[] = [];
    const visible = new VisibleInputIndex();
    for (let i = this.seen; i < raw.length && items.length < 8; i++) {
      const obs = raw[i]!;
      if (
        !obs.ok ||
        obs.name !== "filesystem.read_file" ||
        typeof obs.output !== "string" ||
        obs.output.length < 800 ||
        String(obs.arguments?.path).startsWith("evidence:")
      )
        continue;
      const { ref, finding } = memory.note(obs);
      if (!("uri" in ref)) continue;
      const extra = detail(obs, finding);
      if (
        extra &&
        visible.first(JSON.stringify([obs.arguments, ref.digest]), extra, ref.uri) === undefined
      )
        items.push({ index: i + 1, uri: ref.uri, finding: extra });
    }
    this.seen = raw.length;
    if (!items.length) return;
    this.sources = items;
    this.worker.schedule(
      ++this.generation,
      items.map(({ index, finding }) => ({ index, finding })),
    );
  }
  quotes(cut: number) {
    if (this.closed || !this.current()) return [];
    const selected = this.worker.read(this.generation);
    if (!selected) return [];
    const quotes = [];
    for (const quote of selected) {
      if (quote.index > cut) continue;
      const source = this.sources.find((s) => s.index === quote.index);
      if (!source || !this.allowed(source)) {
        this.close();
        return [];
      }
      quotes.push({ ...quote, uri: source.uri });
    }
    return quotes;
  }
  // Count only a generation actually added to a dispatched request.
  delivered() {
    if (this.closed || !this.status || this.applied === this.generation) return;
    this.used++;
    this.applied = this.generation;
    this.record(this.status);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.release();
    this.worker.cancel();
    this.sources = [];
  }
}
