import path from "node:path";
import type { Session } from "@scrapyard/protocol";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import { PolicyViolationError } from "../src/errors.js";
import { ToolPolicy } from "../src/policy.js";
import { createPlan, helloPatch } from "./helpers.js";

const planSession: Session = {
  id: "00000000-0000-4000-8000-000000000000",
  externalChatId: null,
  repoId: "demo",
  repoPath: "/repos/demo",
  worktreePath: "/data/worktrees/demo",
  executionMode: "REMOTE_REPO",
  workflowMode: "PLAN",
  harnessVersion: "0.7.0",
  status: "RUNNING",
  version: 1,
  plan: createPlan(),
  lastError: null,
  createdAt: 1,
  updatedAt: 1,
};

describe("ToolPolicy", () => {
  it("blocks mutation before approval", () => {
    expect(() => new ToolPolicy().requireApplyPatch(planSession)).toThrow(PolicyViolationError);
  });

  it("blocks sensitive and escaping patch paths", () => {
    const policy = new ToolPolicy();
    expect(() =>
      policy.validatePatch(
        "diff --git a/.env b/.env\n--- a/.env\n+++ b/.env\n@@ -0,0 +1 @@\n+SECRET=x\n",
      ),
    ).toThrow(/sensitive file/);
    expect(() =>
      policy.validatePatch("diff --git a/../host b/../host\n--- a/../host\n+++ b/../host\n"),
    ).toThrow(/unsafe/);
  });

  it("accepts a normal worktree patch in ACT mode", () => {
    const policy = new ToolPolicy();
    policy.requireApplyPatch({ ...planSession, workflowMode: "ACT" });
    expect(() => policy.validatePatch(helloPatch())).not.toThrow();
  });

  it("keeps a completed ACT session immutable", () => {
    expect(() =>
      new ToolPolicy().requireApplyPatch({
        ...planSession,
        workflowMode: "ACT",
        status: "COMPLETED",
      }),
    ).toThrow(/COMPLETED/);
  });

  it("runs the all-TypeScript pre-tool guard deterministically", async () => {
    const guard = path.join(process.cwd(), "scripts/guard-sensitive-files.ts");
    const safe = await execa(process.execPath, ["--import", "tsx", guard], {
      reject: false,
      input: JSON.stringify({ patch: helloPatch() }),
    });
    expect(safe.exitCode).toBe(0);

    const unsafe = await execa(process.execPath, ["--import", "tsx", guard], {
      reject: false,
      input: JSON.stringify({
        patch: "diff --git a/.env b/.env\n--- a/.env\n+++ b/.env\n@@ -0,0 +1 @@\n+SECRET=x\n",
      }),
    });
    expect(unsafe.exitCode).toBe(1);
    expect(unsafe.stderr).toContain(".env");
  });
});
