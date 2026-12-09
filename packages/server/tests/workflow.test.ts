import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
    await services.engine.resolveApproval(session.id, true);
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

  it("resumes a pending tool after store and engine recreation", async () => {
    const first = createServices(fixture.settings, new FakePlanningModel());
    const session = await first.engine.createSession("demo");
    await first.engine.generatePlan(session.id, "Append scrapyard");
    await first.engine.resolveApproval(session.id, true);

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
      `version: "0.8.0"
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
    await services.engine.resolveApproval(session.id, true);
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
    await first.engine.resolveApproval(session.id, true);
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
