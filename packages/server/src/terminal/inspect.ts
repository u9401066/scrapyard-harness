// SPDX-License-Identifier: Apache-2.0
import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import {
  termExecInputSchema,
  type WorktreeProbe,
  worktreeInspectionSchema,
} from "@scrapyard/protocol";
import { WorkflowConflictError } from "../errors.js";
import type { Services } from "../services.js";

// No input is interpolated. Inspect only root directory entry types, never file contents.
const inventory = `
const names = ["package.json", "tsconfig.json", "Cargo.toml", "go.mod", "pyproject.toml"];
const entries = require("node:fs").readdirSync(".", {withFileTypes:true}).filter(e=>!e.name.startsWith("."));
const files = entries.filter(e=>e.isFile());
console.log(JSON.stringify({files:files.length, directories:entries.filter(e=>e.isDirectory()).length,
  manifests:names.filter(n=>files.some(e=>e.name===n))}));
`;

export function worktreeInspector(services: Services, root: string) {
  const pending = new Set<string>();
  return async (sessionId: string, { probe, planSeq }: WorktreeProbe) => {
    const session = services.store.getSession(sessionId);
    if (
      session.executionMode !== "REMOTE_REPO" ||
      !session.repoId ||
      session.archived ||
      session.workflowMode !== "ACT" ||
      !session.plan ||
      session.status === "FAILED" ||
      services.controls.isPaused(sessionId) ||
      services.store.currentPlanSeq(sessionId) !== planSeq ||
      !services.smartTerminal ||
      pending.has(sessionId)
    ) {
      throw new WorkflowConflictError("Inspection needs a current approved remote worktree");
    }
    const agentRunId = services.store.getOrchestratorRunId(sessionId);
    const cwd = services.store.getAgentRun(agentRunId).worktreePath ?? session.worktreePath;
    if (
      cwd !== session.worktreePath ||
      !resolve(cwd).startsWith(resolve(root) + sep) ||
      realpathSync(cwd) !== resolve(cwd)
    )
      throw new WorkflowConflictError("Invalid worktree");
    pending.add(sessionId);
    try {
      const result = await services.smartTerminal.exec(
        { sessionId, agentRunId, role: "orchestrator", groups: ["shell"] },
        termExecInputSchema.parse({
          command: process.execPath,
          args: probe === "runtime" ? ["--version"] : ["--no-addons", "--eval", inventory],
          timeoutMs: 5_000,
          foldMode: "raw",
          maxOutputChars: 1_000,
        }),
      );
      if (result.timedOut || result.exitCode !== 0)
        throw new WorkflowConflictError("Inspection failed");
      return worktreeInspectionSchema.parse({
        probe,
        planSeq,
        sessionId,
        durationMs: result.durationMs,
        node: probe === "runtime" ? result.stdout.trim() : process.version,
        ...(probe === "workspace" ? { workspace: JSON.parse(result.stdout) } : {}),
      });
    } finally {
      pending.delete(sessionId);
    }
  };
}
