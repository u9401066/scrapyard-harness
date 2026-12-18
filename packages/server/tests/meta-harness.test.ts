import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServices } from "../src/services.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace, helloPatch } from "./helpers.js";

describe("MetaHarness", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
    await fs.writeFile(
      path.join(fixture.repoPath, "scrapyard.manifest.yaml"),
      `version: "0.9.0"
routing:
  explorer:
    max_parallel: 4
  coder:
    best_of_n: 2
kv_cache_policy:
  compaction_trigger_ratio: 0.75
hooks: {}
`,
      "utf8",
    );
    await execa("git", ["add", "."], { cwd: fixture.repoPath });
    await execa("git", ["commit", "-m", "add harness manifest"], {
      cwd: fixture.repoPath,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fixture.cleanup();
  });

  async function runningSession() {
    const services = createServices(
      fixture.settings,
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Append scrapyard");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const runId = services.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: "trace-model",
      worktreePath: session.worktreePath,
    });
    services.store.finishAgentRun(runId, {
      status: "failed",
      wallTimeMs: 45_000,
      promptTokens: 1_000,
      cachedTokens: 100,
    });
    return { ...services, session: services.store.getSession(session.id), runId };
  }

  it("[evaluation.evidence] waits for successful primary patches, including beyond event 1000", async () => {
    const { store, engine, session, metaHarness, runId } = await runningSession();
    try {
      for (const [toolCallId, ok, isolated] of [
        ["failed", false, false],
        ["trial", true, true],
      ] as const) {
        const scope = isolated ? { worktreePath: "trial" } : {};
        store.appendEvent(session.id, runId, "TOOL_PROPOSED", {
          tool: "apply_patch",
          toolCallId,
          patch: helloPatch(),
          ...scope,
        });
        store.appendEvent(session.id, runId, "TOOL_RESULT", { toolCallId, ok, ...scope });
      }
      const before = store.latestEventSequence(session.id);
      await expect(metaHarness.analyzeAndEvolve(session)).resolves.toBeNull();
      expect(store.latestEventSequence(session.id)).toBe(before);
      expect(store.listEvolutionProposals(session.id)).toHaveLength(0);
      for (let i = 0; i < 1_005; i++) {
        store.appendEvent(session.id, runId, "CONTEXT_PROJECTED", { mode: "mid-loop" });
      }
      expect(metaHarness.metrics(session.id).compactions).toBe(1_005);
      expect((await engine.applyPatch(session.id, helloPatch())).ok).toBe(true);
      await metaHarness.analyzeAndEvolve(session);
      expect(store.listEvolutionProposals(session.id).map((p) => p.status)).toEqual(["verified"]);
    } finally {
      store.close();
    }
  });

  it("[evaluation.dedup] skips a verified candidate after cooldown until the evidence changes", async () => {
    const { store, engine, session, metaHarness, runId } = await runningSession();
    try {
      expect((await engine.applyPatch(session.id, helloPatch())).ok).toBe(true);
      await metaHarness.analyzeAndEvolve(session);
      expect(store.listEvolutionProposals(session.id).map((p) => p.status)).toEqual(["verified"]);
      const afterReplay = store.latestEventSequence(session.id);
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_601_000);
      await expect(metaHarness.analyzeAndEvolve(session)).resolves.toBeNull();
      expect(store.latestEventSequence(session.id)).toBe(afterReplay);
      store.appendEvent(session.id, runId, "ESCALATED", {});
      await metaHarness.analyzeAndEvolve(session);
      expect(store.listEvolutionProposals(session.id).map((p) => p.status)).toEqual([
        "verified",
        "verified",
      ]);
      const metrics = metaHarness.metrics(session.id);
      store.appendEvent(session.id, runId, "TOOL_PROPOSED", {
        tool: "apply_patch",
        toolCallId: "another-patch",
        patch: helloPatch().replace(
          "@@ -1 +1,2 @@\n hello\n+scrapyard",
          "@@ -2 +2,2 @@\n scrapyard\n+another",
        ),
      });
      store.appendEvent(session.id, runId, "TOOL_RESULT", {
        toolCallId: "another-patch",
        ok: true,
      });
      expect(metaHarness.metrics(session.id)).toEqual(metrics);
      expect(await metaHarness.analyzeAndEvolve(session)).toBeNull();
      clock.mockReturnValue(Date.now() + 3_601_000);
      expect((await metaHarness.analyzeAndEvolve(session))?.status).toBe("verified");
      expect(store.listEvolutionProposals(session.id)).toHaveLength(3);
    } finally {
      store.close();
    }
  });

  it("[evaluation.manual] rejects an explicit replay with no evidence and preserves the error", async () => {
    const { store, session, metaHarness } = await runningSession();
    try {
      const proposal = await metaHarness.propose(session.id);
      if (!proposal) throw new Error("expected manual proposal");
      await expect(metaHarness.shadowReplay(proposal.id)).rejects.toThrow(
        "no successful patch trace",
      );
      expect(store.getEvolutionProposal(proposal.id).status).toBe("rejected");
    } finally {
      store.close();
    }
  });

  it("[evaluation.replay] proposes, shadow-replays, and applies only a verified manifest change", async () => {
    const services = await runningSession();
    const { session } = services;
    const tool = await services.engine.applyPatch(session.id, helloPatch());
    expect(tool.ok).toBe(true);

    const proposal = await services.metaHarness.propose(session.id);
    expect(proposal?.status).toBe("proposed");
    if (!proposal) {
      throw new Error("expected a manifest proposal");
    }
    expect(
      (
        proposal.proposedManifest.routing as {
          coder: { best_of_n: number };
        }
      ).coder.best_of_n,
    ).toBe(3);

    const replay = await services.metaHarness.shadowReplay(proposal.id);
    expect(replay.passed).toBe(true);
    expect(services.store.getEvolutionProposal(proposal.id).status).toBe("verified");

    const applied = await services.metaHarness.apply(proposal.id);
    expect(applied.status).toBe("applied");
    const manifest = await fs.readFile(
      path.join(session.worktreePath, "scrapyard.manifest.yaml"),
      "utf8",
    );
    expect(manifest).toContain("best_of_n: 3");
    expect(services.store.listEvents(session.id).map((event) => event.eventType)).toEqual(
      expect.arrayContaining(["EVOLUTION_PROPOSED", "EVOLUTION_REPLAYED", "EVOLUTION_ACCEPTED"]),
    );
    services.store.close();
  });
});
