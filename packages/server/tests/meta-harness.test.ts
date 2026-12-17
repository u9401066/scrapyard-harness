import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
    await fixture.cleanup();
  });

  it("[evaluation.replay] proposes, shadow-replays, and applies only a verified manifest change", async () => {
    const services = createServices(
      fixture.settings,
      new FakePlanningModel(),
      new FakeAgentModel(),
    );
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Append scrapyard");
    await services.engine.resolveApproval(session.id, true);
    const failedRun = services.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: "trace-model",
      worktreePath: session.worktreePath,
    });
    services.store.finishAgentRun(failedRun, {
      status: "failed",
      wallTimeMs: 45_000,
      promptTokens: 1_000,
      cachedTokens: 100,
    });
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
