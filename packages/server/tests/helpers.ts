import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { KernelTurn } from "@scrapyard/kernel";
import type { AgentDefinition, PlanSpec } from "@scrapyard/protocol";
import { execa } from "execa";
import type { Settings } from "../src/config.js";
import type {
  AgentModel,
  AgentStepGeneration,
  AgentToolDescriptor,
  PlanGeneration,
  PlanningModel,
} from "../src/model/types.js";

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

export class FakeAgentModel implements AgentModel {
  readonly modelId = "test-agent-model";

  async step(
    definition: AgentDefinition,
    _turn: KernelTurn,
    _tools: readonly AgentToolDescriptor[],
  ): Promise<AgentStepGeneration> {
    if (definition.role === "coder") {
      return {
        step: {
          type: "final",
          content: helloPatch(),
          artifact: { patch: helloPatch() },
        },
        promptTokens: 100,
        cachedTokens: 40,
        completionTokens: 25,
      };
    }
    if (definition.role === "verifier") {
      return {
        step: {
          type: "final",
          content: "candidate passed deterministic verification",
          artifact: { approved: true, reason: "diff and hooks are valid" },
        },
        promptTokens: 100,
        cachedTokens: 50,
        completionTokens: 10,
      };
    }
    return {
      step: {
        type: "final",
        content: `Explorer ${definition.name} found one bounded task surface.`,
        artifact: { summary: "hello.txt is the only affected file" },
      },
      promptTokens: 80,
      cachedTokens: 30,
      completionTokens: 15,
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
      modelProvider: "auto",
      modelBaseUrl: "http://127.0.0.1:8081/v1",
      modelName: "test-model",
      modelApiKey: "local",
      modelRoutesJson: "{}",
      executionProfile: "adaptive",
      maxRepairRounds: 2,
      compactionTriggerChars: 48_000,
      maxReasoningChars: 12_000,
      modelStreaming: false,
      githubEnabled: false,
      host: "127.0.0.1",
      port: 8080,
      commandTimeoutSeconds: 30,
      modelTimeoutSeconds: 30,
      manifestMaxBytes: 262_144,
      continuousEnabled: false,
      continuousIntervalMs: 5_000,
      maxConcurrentSessions: 4,
      worktreeRetentionMs: 86_400_000,
      evolutionIntervalMs: 3_600_000,
      mcpServersJson: "[]",
      userPluginDir: undefined,
      pluginPaths: [path.join(process.cwd(), "plugins")],
      pluginDataDir: path.join(dataDir, "plugin-data"),
      llamaCppEndpoint: "http://127.0.0.1:8081",
      llamaOrchestratorSlot: 0,
      llamaSubagentSlots: [1, 2, 3],
    },
    cleanup: async () => {
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}
