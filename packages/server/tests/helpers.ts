import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PlanSpec } from "@scrapyard/protocol";
import { execa } from "execa";
import type { Settings } from "../src/config.js";
import type { PlanGeneration, PlanningModel } from "../src/model/types.js";

export class FakePlanningModel implements PlanningModel {
  readonly modelId = "test-model";

  async generatePlan(objective: string, _repositorySummary: string): Promise<PlanGeneration> {
    return {
      plan: createPlan(objective),
      promptTokens: 100,
      cachedTokens: 60,
      completionTokens: 30,
    };
  }
}

export function createPlan(objective = "Update the greeting"): PlanSpec {
  return {
    objective,
    summary: "Make the smallest change and verify it deterministically.",
    tasks: [
      {
        id: randomUUID(),
        title: "Update hello.txt",
        verification: "Read hello.txt and assert both expected lines are present.",
      },
    ],
  };
}

export function helloPatch(): string {
  return `diff --git a/hello.txt b/hello.txt
--- a/hello.txt
+++ b/hello.txt
@@ -1 +1,2 @@
 hello
+scrapyard
`;
}

export async function fixtureWorkspace(): Promise<{
  root: string;
  repoPath: string;
  settings: Settings;
  cleanup: () => Promise<void>;
}> {
  const root = await fs.mkdtemp(path.join(tmpdir(), "scrapyard-test-"));
  const repositoryRoot = path.join(root, "repos");
  const repoPath = path.join(repositoryRoot, "demo");
  const dataDir = path.join(root, "data");
  await fs.mkdir(repoPath, { recursive: true });
  await fs.writeFile(path.join(repoPath, "hello.txt"), "hello\n", "utf8");
  await execa("git", ["init", "-b", "main"], { cwd: repoPath });
  await execa("git", ["config", "user.name", "Scrapyard Test"], { cwd: repoPath });
  await execa("git", ["config", "user.email", "scrapyard-test@localhost"], {
    cwd: repoPath,
  });
  await execa("git", ["add", "."], { cwd: repoPath });
  await execa("git", ["commit", "-m", "initial"], { cwd: repoPath });
  return {
    root,
    repoPath,
    settings: {
      repositoryRoot,
      dataDir,
      databasePath: path.join(dataDir, "scrapyard.sqlite3"),
      worktreeRoot: path.join(dataDir, "worktrees"),
      modelBaseUrl: "http://127.0.0.1:8081/v1",
      modelName: "test-model",
      modelApiKey: "local",
      host: "127.0.0.1",
      port: 8080,
      commandTimeoutSeconds: 30,
      modelTimeoutSeconds: 30,
      manifestMaxBytes: 262_144,
    },
    cleanup: async () => {
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}
