import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { executionProfileSchema } from "@scrapyard/protocol";
import { z } from "zod";
import { contextBudgetSchema } from "./context/budget.js";

import { validModelUrl } from "./local-network.js";
import { validInferenceModel } from "./model/inference-catalog.js";
import { outputBudgetSchema } from "./model/output-budget.js";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_DEFAULT_PLUGINS_DIR = path.resolve(MODULE_DIR, "../../../plugins");

const settingsSchema = z.object({
  deliveryImports: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  improvementDir: z.string().min(1).optional(),
  contextBudget: contextBudgetSchema.optional(),
  outputBudget: outputBudgetSchema.optional(),
  contextReview: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  repositoryRoot: z.string().min(1).default("/repos"),
  dataDir: z.string().min(1).default("/data"),
  modelProvider: z.enum(["auto", "openai", "llama-cpp"]).default("auto"),
  modelBaseUrl: z
    .string()
    .refine(validModelUrl, "A local inference address is required")
    .default("http://llama-server:8081/v1"),
  modelName: z
    .string()
    .refine(validInferenceModel, "A local model ID is required")
    .default("inking2-mini-26b"),
  modelApiKey: z.string().min(1).default("local"),
  modelRoutesJson: z.string().default("{}"),
  maxTokensPerSession: z.coerce.number().int().positive().optional(),
  executionProfile: executionProfileSchema.default("adaptive"),
  maxRepairRounds: z.coerce.number().int().min(0).max(5).default(2),
  compactionTriggerChars: z.coerce.number().int().min(4_000).max(500_000).default(48_000),
  maxReasoningChars: z.coerce.number().int().min(500).max(200_000).default(12_000),
  modelImages: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((value) => value === true || value === "true")
    .optional(),
  modelStreaming: z
    .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
    .transform((value) => value === true || value === "true" || value === "1")
    .default(false),
  projectGithub: z.boolean().optional(),
  projectGitlab: z.boolean().optional(),
  githubEnabled: z
    .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
    .transform((value) => value === true || value === "true" || value === "1")
    .default(false),
  apiToken: z.string().min(1).optional(),
  webUrl: z.url({ protocol: /^https?$/ }).optional(),
  host: z.string().min(1).default("127.0.0.1"),
  port: z.coerce.number().int().min(1).max(65_535).default(8080),
  commandTimeoutSeconds: z.coerce.number().positive().max(3_600).default(120),
  modelTimeoutSeconds: z.coerce.number().positive().max(3_600).default(120),
  manifestMaxBytes: z.coerce.number().int().positive().default(262_144),
  continuousEnabled: z
    .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
    .transform((value) => value === true || value === "true" || value === "1")
    .default(true),
  continuousIntervalMs: z.coerce.number().int().min(100).max(3_600_000).default(5_000),
  maxConcurrentSessions: z.coerce.number().int().min(1).max(32).default(4),
  worktreeRetentionMs: z.coerce.number().int().min(0).max(2_592_000_000).default(86_400_000),
  evolutionIntervalMs: z.coerce.number().int().min(1_000).max(86_400_000).default(3_600_000),
  mcpServersJson: z.string().default("[]"),
  userPluginDir: z
    .string()
    .optional()
    .transform((value) => (value ? path.resolve(value) : undefined)),
  pluginPaths: z
    .string()
    .optional()
    .transform((value) => {
      if (value === undefined) {
        return [defaultPluginsDirectory()];
      }
      return value
        .split(path.delimiter)
        .map((entry) => entry.trim())
        .filter(Boolean);
    }),
  llamaCppEndpoint: z
    .string()
    .refine(validModelUrl, "A local inference address is required")
    .default("http://llama-server:8081"),
  llamaOrchestratorSlot: z.coerce.number().int().nonnegative().default(0),
  llamaSubagentSlots: z
    .string()
    .default("1,2,3")
    .transform((value) =>
      value
        .split(",")
        .map((entry) => Number(entry.trim()))
        .filter((entry) => Number.isInteger(entry) && entry >= 0),
    ),
});

export type Settings = z.infer<typeof settingsSchema> & {
  databasePath: string;
  worktreeRoot: string;
  pluginDataDir: string;
};

export function loadSettings(environment: NodeJS.ProcessEnv = process.env): Settings {
  if (
    environment.SCRAPYARD_REASONING_CRITIC_URL ||
    environment.SCRAPYARD_REASONING_CRITIC_MODEL ||
    environment.SCRAPYARD_REASONING_CHECKS_JSON
  )
    throw new Error("External reasoning advisors were removed. Unset the legacy critic settings.");
  const parsed = settingsSchema.parse({
    deliveryImports: environment.SCRAPYARD_DELIVERY_IMPORTS,
    improvementDir: environment.SCRAPYARD_IMPROVEMENT_DIR,
    contextReview: environment.SCRAPYARD_CONTEXT_REVIEW,
    contextBudget: {
      contextWindow: environment.SCRAPYARD_CONTEXT_WINDOW,
      reserveTokens: environment.SCRAPYARD_CONTEXT_RESERVE_TOKENS,
      keepRecentTokens: environment.SCRAPYARD_CONTEXT_KEEP_TOKENS,
      triggerRatio: environment.SCRAPYARD_CONTEXT_TRIGGER_RATIO,
    },
    repositoryRoot: environment.SCRAPYARD_REPOSITORY_ROOT,
    dataDir: environment.SCRAPYARD_DATA_DIR,
    modelProvider: environment.SCRAPYARD_MODEL_PROVIDER,
    modelBaseUrl: environment.SCRAPYARD_MODEL_BASE_URL,
    modelName: environment.SCRAPYARD_MODEL_NAME,
    modelApiKey: environment.SCRAPYARD_MODEL_API_KEY,
    modelRoutesJson: environment.SCRAPYARD_MODEL_ROUTES_JSON,
    outputBudget: environment.SCRAPYARD_OUTPUT_BUDGET_JSON
      ? JSON.parse(environment.SCRAPYARD_OUTPUT_BUDGET_JSON)
      : undefined,
    maxTokensPerSession: environment.SCRAPYARD_MAX_TOKENS_PER_SESSION || undefined,
    executionProfile: environment.SCRAPYARD_EXECUTION_PROFILE,
    maxRepairRounds: environment.SCRAPYARD_MAX_REPAIR_ROUNDS,
    compactionTriggerChars: environment.SCRAPYARD_COMPACTION_TRIGGER_CHARS,
    maxReasoningChars: environment.SCRAPYARD_MAX_REASONING_CHARS,
    modelImages: environment.SCRAPYARD_MODEL_IMAGES ?? "false",
    modelStreaming: environment.SCRAPYARD_MODEL_STREAMING,
    projectGithub: environment.SCRAPYARD_PROJECT_GITHUB === "1",
    projectGitlab: environment.SCRAPYARD_PROJECT_GITLAB === "1",
    githubEnabled: environment.SCRAPYARD_GITHUB_ENABLED,
    apiToken: environment.SCRAPYARD_API_TOKEN || undefined,
    webUrl: environment.SCRAPYARD_WEB_URL || undefined,
    host: environment.SCRAPYARD_HOST,
    port: environment.SCRAPYARD_PORT,
    commandTimeoutSeconds: environment.SCRAPYARD_COMMAND_TIMEOUT_SECONDS,
    modelTimeoutSeconds: environment.SCRAPYARD_MODEL_TIMEOUT_SECONDS,
    manifestMaxBytes: environment.SCRAPYARD_MANIFEST_MAX_BYTES,
    continuousEnabled: environment.SCRAPYARD_CONTINUOUS_ENABLED,
    continuousIntervalMs: environment.SCRAPYARD_CONTINUOUS_INTERVAL_MS,
    maxConcurrentSessions: environment.SCRAPYARD_MAX_CONCURRENT_SESSIONS,
    worktreeRetentionMs: environment.SCRAPYARD_WORKTREE_RETENTION_MS,
    evolutionIntervalMs: environment.SCRAPYARD_EVOLUTION_INTERVAL_MS,
    mcpServersJson: environment.SCRAPYARD_MCP_SERVERS_JSON,
    userPluginDir: environment.SCRAPYARD_USER_PLUGIN_DIR,
    pluginPaths: environment.SCRAPYARD_PLUGIN_PATHS,
    llamaCppEndpoint: environment.SCRAPYARD_LLAMA_CPP_ENDPOINT,
    llamaOrchestratorSlot: environment.SCRAPYARD_LLAMA_ORCHESTRATOR_SLOT,
    llamaSubagentSlots: environment.SCRAPYARD_LLAMA_SUBAGENT_SLOTS,
  });
  const dataDir = path.resolve(parsed.dataDir);
  return {
    ...parsed,
    repositoryRoot: path.resolve(parsed.repositoryRoot),
    dataDir,
    databasePath: path.join(dataDir, "scrapyard.sqlite3"),
    worktreeRoot: path.join(dataDir, "worktrees"),
    pluginDataDir: path.join(dataDir, "plugin-data"),
  };
}

export function shouldUseLlamaContext(
  settings: Pick<Settings, "modelProvider" | "modelBaseUrl" | "llamaCppEndpoint">,
): boolean {
  if (settings.modelProvider === "llama-cpp") {
    return true;
  }
  if (settings.modelProvider === "openai") {
    return false;
  }
  try {
    const modelOrigin = new URL(settings.modelBaseUrl).origin;
    const llamaOrigin = new URL(settings.llamaCppEndpoint).origin;
    return modelOrigin === llamaOrigin;
  } catch {
    return false;
  }
}

function defaultPluginsDirectory(): string {
  const cwdPlugins = path.resolve(process.cwd(), "plugins");
  if (existsSync(cwdPlugins)) {
    return cwdPlugins;
  }
  if (existsSync(REPO_DEFAULT_PLUGINS_DIR)) {
    return REPO_DEFAULT_PLUGINS_DIR;
  }
  return cwdPlugins;
}
