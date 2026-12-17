import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  EvolutionMetrics,
  EvolutionProposal,
  EvolutionReplay,
  Session,
} from "@scrapyard/protocol";
import { HARNESS_VERSION } from "@scrapyard/protocol";
import { parse, stringify } from "yaml";
import type { GitWorktreeBackend } from "./backends/git-worktree.js";
import { createUnifiedPatch } from "./code-mutate/unified-diff.js";
import type { HookRunner } from "./hooks.js";
import type { ToolPolicy } from "./policy.js";
import type { EventStore } from "./store/event-store.js";
import type { WorkflowEngine } from "./workflow/engine.js";

type ReplayResult = {
  ok: boolean;
  wallTimeMs: number;
  error: string | null;
};

export class MetaHarness {
  constructor(
    private readonly store: EventStore,
    private readonly backend: GitWorktreeBackend,
    private readonly hookRunner: HookRunner,
    private readonly policy: ToolPolicy,
    private readonly workflow: WorkflowEngine,
  ) {}

  metrics(sessionId?: string): EvolutionMetrics {
    const targetSessions = sessionId
      ? [this.store.getSession(sessionId)]
      : this.store.listSessions();
    const runs = targetSessions.flatMap((session) => this.store.listAgentRuns(session.id));
    const events = targetSessions.flatMap((session) => this.store.listEvents(session.id, 0, 2_000));
    const completed = runs.filter((run) => run.status !== "running");
    const passed = completed.filter((run) => run.status === "completed").length;
    const wallTimeMs = completed.reduce((sum, run) => sum + run.wallTimeMs, 0);
    const promptTokens = completed.reduce((sum, run) => sum + run.promptTokens, 0);
    const completionTokens = completed.reduce((sum, run) => sum + run.completionTokens, 0);
    const cachedTokens = completed.reduce((sum, run) => sum + run.cachedTokens, 0);
    const repairAttempts = events.filter((event) => event.eventType === "REPAIR_ATTEMPTED").length;
    const escalations = events.filter((event) => event.eventType === "ESCALATED").length;
    const compactions = events.filter((event) => event.eventType === "CONTEXT_PROJECTED").length;
    return {
      passRate: completed.length === 0 ? 0 : passed / completed.length,
      averageWallTimeMs: completed.length === 0 ? 0 : Math.round(wallTimeMs / completed.length),
      cacheHitRate: promptTokens === 0 ? 0 : cachedTokens / promptTokens,
      sampleCount: completed.length,
      repairAttempts,
      escalations,
      compactions,
      averageTokensPerRun:
        completed.length === 0
          ? 0
          : Math.round((promptTokens + completionTokens) / completed.length),
    };
  }

  async propose(sessionId: string): Promise<EvolutionProposal | null> {
    const session = this.store.getSession(sessionId);
    const metrics = this.metrics(sessionId);
    const baseline = await this.loadManifest(session.worktreePath);
    const candidate = structuredClone(baseline);
    const routing = objectAt(candidate, "routing");
    const coder = objectAt(routing, "coder");
    const explorer = objectAt(routing, "explorer");
    const cache = objectAt(candidate, "kv_cache_policy");
    let changed = false;
    const bestOfN = numeric(coder.best_of_n, 1);
    if (metrics.sampleCount > 0 && metrics.passRate < 0.8 && bestOfN < 4) {
      coder.best_of_n = bestOfN + 1;
      changed = true;
    }
    const maxRepairRounds = numeric(coder.max_repair_rounds, 2);
    if (
      metrics.sampleCount > 0 &&
      ((metrics.escalations ?? 0) > 0 || metrics.passRate < 0.8) &&
      maxRepairRounds < 4
    ) {
      coder.max_repair_rounds = maxRepairRounds + 1;
      changed = true;
    }
    const maxParallel = numeric(explorer.max_parallel, 1);
    if (metrics.sampleCount > 0 && metrics.averageWallTimeMs > 30_000 && maxParallel < 4) {
      explorer.max_parallel = maxParallel + 1;
      changed = true;
    }
    if (
      metrics.sampleCount > 0 &&
      (metrics.cacheHitRate < 0.2 || (metrics.compactions ?? 0) > 0) &&
      numeric(cache.compaction_trigger_ratio, 0.75) > 0.65
    ) {
      cache.compaction_trigger_ratio = 0.65;
      changed = true;
    }
    if (!changed) {
      return null;
    }
    return this.store.createEvolutionProposal({
      sessionId,
      title:
        "Tune harness routing, repair budget, and cache compaction from observed trace metrics",
      baselineManifest: baseline,
      proposedManifest: candidate,
      rationale: [
        `pass_rate=${metrics.passRate.toFixed(3)}`,
        `average_wall_time_ms=${metrics.averageWallTimeMs}`,
        `cache_hit_rate=${metrics.cacheHitRate.toFixed(3)}`,
        `repairs=${metrics.repairAttempts ?? 0}`,
        `escalations=${metrics.escalations ?? 0}`,
        `compactions=${metrics.compactions ?? 0}`,
        "Proposal is persisted and must pass shadow replay before approval.",
      ].join("; "),
      metrics,
    });
  }

  async shadowReplay(proposalId: string): Promise<EvolutionReplay> {
    const proposal = this.store.getEvolutionProposal(proposalId);
    if (!proposal.sessionId) {
      throw new Error("shadow replay requires a source session");
    }
    const session = this.store.getSession(proposal.sessionId);
    this.store.updateEvolutionProposalStatus(proposal.id, "replaying");
    const patches = this.successfulPatches(session.id);
    if (patches.length === 0) {
      this.store.updateEvolutionProposalStatus(proposal.id, "rejected");
      throw new Error("no successful patch trace is available for shadow replay");
    }
    const started = performance.now();
    const baseline = await this.runVariant(session, proposal.baselineManifest, patches, "baseline");
    const candidate = await this.runVariant(
      session,
      proposal.proposedManifest,
      patches,
      "candidate",
    );
    const passed =
      baseline.ok && candidate.ok && candidate.wallTimeMs <= baseline.wallTimeMs * 1.25 + 250;
    const replay = this.store.saveEvolutionReplay({
      proposalId: proposal.id,
      sessionId: session.id,
      baselineResult: baseline,
      candidateResult: candidate,
      passed,
      wallTimeMs: Math.round(performance.now() - started),
    });
    this.store.updateEvolutionProposalStatus(proposal.id, passed ? "verified" : "rejected");
    this.store.appendEvent(
      session.id,
      this.store.getOrchestratorRunId(session.id),
      "EVOLUTION_REPLAYED",
      {
        proposalId: proposal.id,
        replayId: replay.id,
        passed,
        baseline,
        candidate,
      },
    );
    return replay;
  }

  async apply(proposalId: string): Promise<EvolutionProposal> {
    const proposal = this.store.getEvolutionProposal(proposalId);
    if (proposal.status !== "verified" || !proposal.sessionId) {
      throw new Error("only a verified proposal with a source session can be applied");
    }
    const session = this.store.getSession(proposal.sessionId);
    const manifestPath = path.join(session.worktreePath, "scrapyard.manifest.yaml");
    const existing = await fs.readFile(manifestPath, "utf8").catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return null;
      }
      throw error;
    });
    const nextContent = stringify(proposal.proposedManifest);
    const patch = createUnifiedPatch(
      existing === null ? "/dev/null" : "a/scrapyard.manifest.yaml",
      "b/scrapyard.manifest.yaml",
      existing ?? "",
      nextContent,
    );
    if (!patch.trim()) {
      throw new Error("manifest proposal produced no diff");
    }
    this.policy.validatePatch(patch);
    const result = await this.workflow.applyPatch(session.id, patch);
    if (!result.ok) {
      throw new Error(result.error ?? "manifest proposal patch failed");
    }
    const applied = this.store.updateEvolutionProposalStatus(proposal.id, "applied");
    this.store.appendEvent(
      session.id,
      this.store.getOrchestratorRunId(session.id),
      "EVOLUTION_ACCEPTED",
      { proposalId: proposal.id, status: "applied" },
    );
    return applied;
  }

  async analyzeAndEvolve(session: Session): Promise<EvolutionProposal | null> {
    const recent = this.store
      .listEvolutionProposals()
      .find(
        (proposal) =>
          proposal.sessionId === session.id && proposal.createdAt > Date.now() - 60 * 60_000,
      );
    if (recent) {
      return null;
    }
    const proposal = await this.propose(session.id);
    if (proposal) {
      await this.shadowReplay(proposal.id);
    }
    return proposal;
  }

  private successfulPatches(sessionId: string): string[] {
    const events = this.store.listEvents(sessionId, 0, 1_000);
    const successful = new Set(
      events
        .filter((event) => event.eventType === "TOOL_RESULT" && event.payload.ok === true)
        .map((event) => event.payload.toolCallId)
        .filter((id): id is string => typeof id === "string"),
    );
    return events
      .filter(
        (event) =>
          event.eventType === "TOOL_PROPOSED" &&
          event.payload.worktreePath === undefined &&
          typeof event.payload.toolCallId === "string" &&
          successful.has(event.payload.toolCallId) &&
          typeof event.payload.patch === "string",
      )
      .map((event) => event.payload.patch as string);
  }

  private async runVariant(
    session: Session,
    manifest: Record<string, unknown>,
    patches: string[],
    label: string,
  ): Promise<ReplayResult> {
    const worktreePath = await this.backend.createWorktree(
      session.repoPath,
      `${session.id}-replay-${label}-${randomUUID()}`,
    );
    const started = performance.now();
    try {
      await fs.writeFile(
        path.join(worktreePath, "scrapyard.manifest.yaml"),
        stringify(manifest),
        "utf8",
      );
      for (const patch of patches) {
        this.policy.validatePatch(patch);
        await this.hookRunner.run(worktreePath, "pre_tool_use", "apply_patch", {
          sessionId: session.id,
          patch,
          shadowReplay: label,
        });
        await this.backend.applyPatch(worktreePath, patch);
        await this.hookRunner.run(worktreePath, "post_tool_use", "apply_patch", {
          sessionId: session.id,
          shadowReplay: label,
        });
      }
      await this.hookRunner.run(worktreePath, "on_stop", "on_stop", {
        sessionId: session.id,
        shadowReplay: label,
      });
      return {
        ok: true,
        wallTimeMs: Math.round(performance.now() - started),
        error: null,
      };
    } catch (error) {
      return {
        ok: false,
        wallTimeMs: Math.round(performance.now() - started),
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      await this.backend.removeWorktree(session.repoPath, worktreePath);
    }
  }

  private async loadManifest(worktreePath: string): Promise<Record<string, unknown>> {
    const manifestPath = path.join(worktreePath, "scrapyard.manifest.yaml");
    try {
      const parsed = parse(await fs.readFile(manifestPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
    }
    return {
      version: HARNESS_VERSION,
      workflow: { default_mode: "PLAN", auto_checkpoint: true },
      routing: {
        explorer: { max_parallel: 4 },
        coder: { best_of_n: 2 },
      },
      kv_cache_policy: { compaction_trigger_ratio: 0.75 },
      hooks: {},
    };
  }
}

function objectAt(value: Record<string, unknown>, key: string): Record<string, unknown> {
  const child = value[key];
  if (child && typeof child === "object" && !Array.isArray(child)) {
    return child as Record<string, unknown>;
  }
  const created: Record<string, unknown> = {};
  value[key] = created;
  return created;
}

function numeric(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
