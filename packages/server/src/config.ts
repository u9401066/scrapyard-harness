import path from "node:path";
import { z } from "zod";

const settingsSchema = z.object({
  repositoryRoot: z.string().min(1).default("/repos"),
  dataDir: z.string().min(1).default("/data"),
  modelBaseUrl: z.string().url().default("http://llama-server:8081/v1"),
  modelName: z.string().min(1).default("inking2-mini-26b"),
  modelApiKey: z.string().min(1).default("local"),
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
  evolutionIntervalMs: z.coerce.number().int().min(1_000).max(86_400_000).default(3_600_000),
  mcpServersJson: z.string().default("[]"),
});

export type Settings = z.infer<typeof settingsSchema> & {
  databasePath: string;
  worktreeRoot: string;
};

export function loadSettings(environment: NodeJS.ProcessEnv = process.env): Settings {
  const parsed = settingsSchema.parse({
    repositoryRoot: environment.SCRAPYARD_REPOSITORY_ROOT,
    dataDir: environment.SCRAPYARD_DATA_DIR,
    modelBaseUrl: environment.SCRAPYARD_MODEL_BASE_URL,
    modelName: environment.SCRAPYARD_MODEL_NAME,
    modelApiKey: environment.SCRAPYARD_MODEL_API_KEY,
    host: environment.SCRAPYARD_HOST,
    port: environment.SCRAPYARD_PORT,
    commandTimeoutSeconds: environment.SCRAPYARD_COMMAND_TIMEOUT_SECONDS,
    modelTimeoutSeconds: environment.SCRAPYARD_MODEL_TIMEOUT_SECONDS,
    manifestMaxBytes: environment.SCRAPYARD_MANIFEST_MAX_BYTES,
    continuousEnabled: environment.SCRAPYARD_CONTINUOUS_ENABLED,
    continuousIntervalMs: environment.SCRAPYARD_CONTINUOUS_INTERVAL_MS,
    evolutionIntervalMs: environment.SCRAPYARD_EVOLUTION_INTERVAL_MS,
    mcpServersJson: environment.SCRAPYARD_MCP_SERVERS_JSON,
  });
  const dataDir = path.resolve(parsed.dataDir);
  return {
    ...parsed,
    repositoryRoot: path.resolve(parsed.repositoryRoot),
    dataDir,
    databasePath: path.join(dataDir, "scrapyard.sqlite3"),
    worktreeRoot: path.join(dataDir, "worktrees"),
  };
}
