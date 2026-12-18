import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PolicyViolationError } from "../src/errors.js";
import { createServices } from "../src/services.js";
import { FakePlanningModel, fixtureWorkspace, helloPatch } from "./helpers.js";

describe("WorkflowEngine", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("enforces approval and restores the worktree from a shadow checkpoint", async () => {
    const services = createServices(fixture.settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    await expect(services.engine.applyPatch(session.id, helloPatch())).rejects.toBeInstanceOf(
      PolicyViolationError,
    );

    await services.engine.generatePlan(session.id, "Append scrapyard");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const result = await services.engine.applyPatch(session.id, helloPatch());
    expect(result.ok, result.error ?? undefined).toBe(true);
    expect(result.beforeCheckpointSha).toMatch(/^[0-9a-f]{40}$/);
    expect(result.afterCheckpointSha).toMatch(/^[0-9a-f]{40}$/);
    expect(await fs.readFile(path.join(session.worktreePath, "hello.txt"), "utf8")).toBe(
      "hello\nscrapyard\n",
    );

    const checkpoints = services.store.listCheckpoints(session.id);
    expect(checkpoints).toHaveLength(2);
    await services.engine.restoreCheckpoint(session.id, result.beforeCheckpointSha as string);
    expect(await fs.readFile(path.join(session.worktreePath, "hello.txt"), "utf8")).toBe("hello\n");
    expect(services.store.listEvents(session.id).at(-1)?.eventType).toBe("CHECKPOINT_RESTORED");
    services.store.close();
  });

  it("does not replay completed tools across a page boundary and finds later pending patches", async () => {
    const { engine, store } = createServices(fixture.settings, new FakePlanningModel());
    try {
      const s = await engine.createSession("demo");
      await engine.generatePlan(s.id, "two patches");
      await engine.resolveApproval(s.id, true, engine.store.currentPlanSeq(s.id));
      const run = store.getOrchestratorRunId(s.id);
      for (let n = store.listEvents(s.id).length; n < 999; n++)
        store.appendEvent(s.id, run, "LEASE_RENEWED", {});
      const first = await engine.applyPatch(s.id, helloPatch());
      expect(first.ok).toBe(true);
      const second = await engine.applyPatch(
        s.id,
        helloPatch()
          .replace(" hello\n+scrapyard", " hello\n scrapyard\n+later")
          .replace("-1 +1,2", "-1,2 +1,3"),
      );
      expect(second.ok).toBe(true);
      const read = () => fs.readFile(path.join(s.worktreePath, "hello.txt"), "utf8");
      expect(await engine.resume(s.id)).toBeNull();
      expect(await read()).toBe("hello\nscrapyard\nlater\n");
      const pending = randomUUID();
      store.appendEvent(s.id, run, "TOOL_PROPOSED", {
        tool: "apply_patch",
        toolCallId: pending,
        patch: helloPatch()
          .replace("-1 +1,2", "-1,3 +1,4")
          .replace(" hello\n+scrapyard", " hello\n scrapyard\n later\n+recovered"),
      });
      expect(await engine.resume(s.id)).toMatchObject({
        toolCallId: pending,
        resumed: true,
        ok: true,
      });
      expect(await engine.resume(s.id)).toBeNull();
      expect(await read()).toContain("recovered");
    } finally {
      store.close();
    }
  });
  it.each([false, true])(
    "rolls back a failed after-tool checkpoint (isolated %s)",
    async (isolated) => {
      const { engine, store, backend } = createServices(fixture.settings, new FakePlanningModel());
      try {
        const s = await engine.createSession("demo");
        await engine.generatePlan(s.id, "checkpoint");
        await engine.resolveApproval(s.id, true, engine.store.currentPlanSeq(s.id));
        const create = backend.createCheckpoint.bind(backend);
        vi.spyOn(backend, "createCheckpoint").mockImplementation(async (root, id, label) => {
          if (label.startsWith("after-tool:")) throw Error("after checkpoint unavailable");
          return create(root, id, label);
        });
        const target = isolated ? fixture.repoPath : s.worktreePath;
        const result = isolated
          ? await engine.applyPatchForRun(
              s.id,
              store.getOrchestratorRunId(s.id),
              target,
              helloPatch(),
            )
          : await engine.applyPatch(s.id, helloPatch());
        expect(result).toMatchObject({
          ok: false,
          afterCheckpointSha: null,
          error: "after checkpoint unavailable",
        });
        expect(await fs.readFile(path.join(target, "hello.txt"), "utf8")).toBe("hello\n");
        expect(store.listEvents(s.id).filter((e) => e.eventType === "TOOL_RESULT")).toHaveLength(1);
        expect(await engine.resume(s.id)).toBeNull();
      } finally {
        store.close();
      }
    },
  );
  it("resumes a pending tool after store and engine recreation", async () => {
    const first = createServices(fixture.settings, new FakePlanningModel());
    const session = await first.engine.createSession("demo");
    await first.engine.generatePlan(session.id, "Append scrapyard");
    await first.engine.resolveApproval(
      session.id,
      true,
      first.engine.store.currentPlanSeq(session.id),
    );

    const runId = first.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: "test-model",
      parentRunId: first.store.getOrchestratorRunId(session.id),
      worktreePath: session.worktreePath,
    });
    const toolCallId = randomUUID();
    first.store.appendEvent(session.id, runId, "TOOL_PROPOSED", {
      tool: "apply_patch",
      toolCallId,
      patch: helloPatch(),
    });
    const checkpoint = await first.backend.createCheckpoint(
      session.worktreePath,
      session.id,
      `before-tool:${toolCallId}`,
    );
    first.store.saveCheckpoint(checkpoint, runId);
    await first.backend.applyPatch(session.worktreePath, helloPatch());
    first.store.close();

    const resumedServices = createServices(fixture.settings, new FakePlanningModel());
    const result = await resumedServices.engine.resume(session.id);
    expect(result?.resumed).toBe(true);
    expect(result?.ok).toBe(true);
    expect(await fs.readFile(path.join(session.worktreePath, "hello.txt"), "utf8")).toBe(
      "hello\nscrapyard\n",
    );
    const proposals = resumedServices.store
      .listEvents(session.id)
      .filter((event) => event.eventType === "TOOL_PROPOSED");
    const results = resumedServices.store
      .listEvents(session.id)
      .filter((event) => event.eventType === "TOOL_RESULT");
    expect(proposals).toHaveLength(1);
    expect(results).toHaveLength(1);
    resumedServices.store.close();
  });

  it("executes manifest hooks through the TypeScript toolchain", async () => {
    await fs.mkdir(path.join(fixture.repoPath, "scripts"), { recursive: true });
    await fs.copyFile(
      path.join(process.cwd(), "scripts/guard-sensitive-files.ts"),
      path.join(fixture.repoPath, "scripts/guard-sensitive-files.ts"),
    );
    await fs.writeFile(
      path.join(fixture.repoPath, "scrapyard.manifest.yaml"),
      `version: "0.9.0"
hooks:
  pre_tool_use:
    - matcher: apply_patch
      command: tsx scripts/guard-sensitive-files.ts
`,
      "utf8",
    );
    await execa("git", ["add", "."], { cwd: fixture.repoPath });
    await execa("git", ["commit", "-m", "add hook fixture"], {
      cwd: fixture.repoPath,
    });

    const services = createServices(fixture.settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Append scrapyard");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const result = await services.engine.applyPatch(session.id, helloPatch());
    expect(result.ok, result.error ?? undefined).toBe(true);
    expect(result.hooks).toHaveLength(2);
    expect(
      result.hooks.find((hook) => hook.command.includes("guard-sensitive-files.ts"))?.result
        ?.exitCode,
    ).toBe(0);
    expect(
      result.hooks.find((hook) => hook.command === "hygiene:fix_modified")?.result?.exitCode,
    ).toBe(0);
    expect(
      services.store.listEvents(session.id).filter((event) => event.eventType === "HOOK_RESULT"),
    ).toHaveLength(2);
    services.store.close();
  });

  it("can resume a proposal that crashed before its first checkpoint", async () => {
    const first = createServices(fixture.settings, new FakePlanningModel());
    const session = await first.engine.createSession("demo");
    await first.engine.generatePlan(session.id, "Append scrapyard");
    await first.engine.resolveApproval(
      session.id,
      true,
      first.engine.store.currentPlanSeq(session.id),
    );
    const runId = first.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: "test-model",
      parentRunId: first.store.getOrchestratorRunId(session.id),
      worktreePath: session.worktreePath,
    });
    first.store.appendEvent(session.id, runId, "TOOL_PROPOSED", {
      tool: "apply_patch",
      toolCallId: randomUUID(),
      patch: helloPatch(),
    });
    first.store.close();

    const resumedServices = createServices(fixture.settings, new FakePlanningModel());
    const result = await resumedServices.engine.resume(session.id);
    expect(result?.ok).toBe(true);
    expect(result?.beforeCheckpointSha).not.toBeNull();
    expect(await fs.readFile(path.join(session.worktreePath, "hello.txt"), "utf8")).toBe(
      "hello\nscrapyard\n",
    );
    resumedServices.store.close();
  });
});
