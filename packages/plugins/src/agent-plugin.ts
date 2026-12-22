import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { z } from "zod";

export const AGENT_PLUGINS_VERSION = "1.0.0";
export const PLUGIN_SCHEMA_ID = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
export const MCP_SCHEMA_ID = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
const PLUGIN_ROOT_TOKEN = "$" + "{PLUGIN_ROOT}";
const PLUGIN_DATA_TOKEN = "$" + "{PLUGIN_DATA}";

const pluginNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^(?!.*--)(?!.*\.\.)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/);

const authorSchema = z
  .object({
    name: z.string().optional(),
    email: z.string().optional(),
    url: z.string().optional(),
  })
  .strict();

const pluginManifestSchema = z
  .object({
    $schema: z.literal(PLUGIN_SCHEMA_ID),
    name: pluginNameSchema,
    version: z.string().optional(),
    description: z.string().optional(),
    author: authorSchema.optional(),
    homepage: z.string().optional(),
    repository: z.string().optional(),
    license: z.string().optional(),
    keywords: z.array(z.string()).optional(),
    extensions: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const skillFrontmatterSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/)
      .refine((value) => !value.includes("--"), "skill name cannot contain --"),
    description: z.string().min(1).max(1_024),
    license: z.string().optional(),
    compatibility: z.string().max(500).optional(),
    metadata: z.record(z.string(), z.string()).optional(),
    "allowed-tools": z.string().optional(),
  })
  .passthrough();

const mcpHeadersSchema = z.record(z.string(), z.string());

const stdioMcpServerSchema = z
  .object({
    type: z.literal("stdio"),
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    cwd: z
      .string()
      .regex(/^(?:\.\/|\$\{PLUGIN_ROOT\}(?:\/|$)|\$\{PLUGIN_DATA\}(?:\/|$))/)
      .optional(),
  })
  .strict();

const streamableMcpServerSchema = z
  .object({
    type: z.literal("streamable-http"),
    url: z.string(),
    headers: mcpHeadersSchema.optional(),
  })
  .strict();

const sseMcpServerSchema = z
  .object({
    type: z.literal("sse"),
    url: z.string(),
    headers: mcpHeadersSchema.optional(),
  })
  .strict();

const mcpConfigSchema = z
  .object({
    $schema: z.literal(MCP_SCHEMA_ID),
    mcpServers: z.record(z.string(), z.unknown()),
  })
  .strict();

const harnessToolSchema = z
  .object({
    name: z.string().min(1),
    group: z.enum(["filesystem", "git", "shell", "lsp", "mcp", "search"]),
    readOnly: z.boolean(),
    roles: z.array(z.enum(["orchestrator", "explorer", "coder", "verifier", "custom"])).optional(),
    implementation: z.string().min(1),
  })
  .strict();

const harnessLspProviderSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(["vscode-node", "stdio"]),
    languages: z.array(z.string().min(1)).min(1),
    operations: z
      .array(z.enum(["getDiagnostics", "getDefinition", "findReferences", "hoverType"]))
      .min(1),
    priority: z.number().int().default(100),
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
  })
  .strict()
  .superRefine((provider, context) => {
    if (provider.kind === "stdio" && !provider.command) {
      context.addIssue({
        code: "custom",
        message: "stdio LSP providers require command",
      });
    }
    if (provider.kind === "vscode-node" && provider.command) {
      context.addIssue({
        code: "custom",
        message: "vscode-node LSP providers cannot define command",
      });
    }
  });

export const agentMessageCodecSchema = z
  .object({
    kind: z.literal("toon"),
    maxObservationChars: z.number().int().min(512).max(8_000),
    workingMemory: z
      .strictObject({
        pruneAfterTurns: z.number().int().min(1).max(64),
        maxIndexChars: z.number().int().min(512).max(16000),
        beforeCompact: z.strictObject({ keepBatches: z.number().int().min(0).max(8) }).optional(),
        afterCompact: z
          .strictObject({ minimumSavingsPercent: z.number().int().min(0).max(65) })
          .optional(),
      })
      .optional(),
  })
  .strict();
export type AgentMessageCodecConfig = z.infer<typeof agentMessageCodecSchema>;

export const contextManagementSchema = z.strictObject({
  mode: z.enum(["sliding", "brief", "batch", "adaptive"]),
  batch_size: z.number().int().min(2).max(32),
  brief_min_chars: z.number().int().min(1024).max(128000),
  refinement: z
    .strictObject({
      sources: z
        .array(z.enum(["reads", "logs", "reports", "evidence"]))
        .max(4)
        .refine((values) => new Set(values).size === values.length, "Duplicate refinement source")
        .optional(),
      min_repeat_chars: z.number().int().min(128).max(8192).optional(),
      skill_catalog_tokens: z.number().int().min(128).max(4096).optional(),
    })
    .optional(),
});
export type ContextManagement = z.infer<typeof contextManagementSchema>;

const harnessExtensionSchema = z
  .object({
    schemaVersion: z.literal("1"),
    displayName: z.string().optional(),
    messageCodec: agentMessageCodecSchema.optional(),
    contextManagement: contextManagementSchema.optional(),
    assembly: z
      .strictObject({
        layer: z.enum(["core", "guard", "extension"]),
        maturity: z.enum([
          "prototype",
          "experimental",
          "candidate",
          "stable",
          "deprecated",
          "archived",
        ]),
      })
      .optional(),
    tools: z.array(harnessToolSchema).default([]),
    prompts: z.array(z.string().min(1)).default([]),
    agents: z.array(z.string().min(1)).default([]),
    lspProviders: z.array(harnessLspProviderSchema).default([]),
    reviewProviders: z
      .array(
        z
          .object({
            id: z.string().min(1),
            kind: z.literal("typescript-symbol"),
            priority: z.number().int().default(100),
            executable: z.string().optional(),
          })
          .strict(),
      )
      .default([]),
    mergeProviders: z
      .array(
        z
          .object({
            id: z.string().min(1),
            kind: z.literal("typescript-entity"),
            priority: z.number().int().default(100),
          })
          .strict(),
      )
      .default([]),
  })
  .strict();

export type AgentPluginManifest = z.infer<typeof pluginManifestSchema>;
export type SkillFrontmatter = z.infer<typeof skillFrontmatterSchema>;
export type StdioMcpServer = z.infer<typeof stdioMcpServerSchema>;
export type StreamableHttpMcpServer = z.infer<typeof streamableMcpServerSchema>;
export type SseMcpServer = z.infer<typeof sseMcpServerSchema>;
export type PortableMcpServer = StdioMcpServer | StreamableHttpMcpServer | SseMcpServer;
export type ScrapyardHarnessExtension = z.infer<typeof harnessExtensionSchema>;

export type AgentPluginDiagnostic = {
  severity: "warning" | "error";
  component: "plugin" | "skills" | "mcp" | "extension";
  code: string;
  path?: string;
  message: string;
};

export type LoadedSkill = {
  name: string;
  description: string;
  directory: string;
  skillPath: string;
  frontmatter: SkillFrontmatter;
};

export type LoadedMcpServer = {
  name: string;
  configuration: PortableMcpServer;
};

export type LoadedAgentPlugin = {
  root: string;
  manifest: AgentPluginManifest;
  skills: LoadedSkill[];
  mcpServers: LoadedMcpServer[];
  harnessExtension?: ScrapyardHarnessExtension & {
    root: string;
    promptPaths: string[];
    agentPaths: string[];
  };
  diagnostics: AgentPluginDiagnostic[];
};

export class AgentPluginLoadError extends Error {
  constructor(
    message: string,
    readonly diagnostics: AgentPluginDiagnostic[],
  ) {
    super(message);
    this.name = "AgentPluginLoadError";
  }
}

export class AgentPluginRegistry {
  private readonly plugins = new Map<string, LoadedAgentPlugin>();
  private readonly skillOwners = new Map<string, string>();
  private readonly runtimeDiagnostics: AgentPluginDiagnostic[] = [];
  private readonly loadFailures: {
    path: string;
    diagnostics: AgentPluginDiagnostic[];
  }[] = [];

  constructor(private readonly loader = new AgentPluginLoader()) {}

  loadPath(pluginPath: string): LoadedAgentPlugin {
    const plugin = this.loader.load(pluginPath);
    const previous = this.plugins.get(plugin.manifest.name);
    if (previous) {
      throw new AgentPluginLoadError(
        `plugin ${JSON.stringify(plugin.manifest.name)} is already loaded`,
        [
          {
            severity: "error",
            component: "plugin",
            code: "duplicate-plugin",
            path: previous.root,
            message: `duplicate plugin name from ${plugin.root}`,
          },
        ],
      );
    }
    for (const skill of plugin.skills) {
      const owner = this.skillOwners.get(skill.name);
      if (owner) {
        plugin.diagnostics.push({
          severity: "warning",
          component: "skills",
          code: "duplicate-skill",
          path: skill.skillPath,
          message: `skill ${JSON.stringify(skill.name)} is shadowed by plugin ${JSON.stringify(owner)}`,
        });
        continue;
      }
      this.skillOwners.set(skill.name, plugin.manifest.name);
    }
    this.plugins.set(plugin.manifest.name, plugin);
    return plugin;
  }

  loadLocation(location: string): LoadedAgentPlugin[] {
    const resolvedLocation = path.resolve(location);
    if (pathExists(path.join(resolvedLocation, "plugin.json"))) {
      try {
        return [this.loadPath(resolvedLocation)];
      } catch (error) {
        this.loadFailures.push({
          path: resolvedLocation,
          diagnostics:
            error instanceof AgentPluginLoadError
              ? error.diagnostics
              : [
                  {
                    severity: "error",
                    component: "plugin",
                    code: "load-error",
                    path: resolvedLocation,
                    message: errorMessage(error),
                  },
                ],
        });
        return [];
      }
    }
    if (!pathExists(resolvedLocation)) {
      return [];
    }
    const loaded: LoadedAgentPlugin[] = [];
    for (const entry of readdirSync(resolvedLocation, {
      withFileTypes: true,
    })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const candidate = path.join(resolvedLocation, entry.name);
      if (!pathExists(path.join(candidate, "plugin.json"))) {
        continue;
      }
      try {
        loaded.push(this.loadPath(candidate));
      } catch (error) {
        this.loadFailures.push({
          path: candidate,
          diagnostics:
            error instanceof AgentPluginLoadError
              ? error.diagnostics
              : [
                  {
                    severity: "error",
                    component: "plugin",
                    code: "load-error",
                    path: candidate,
                    message: errorMessage(error),
                  },
                ],
        });
      }
    }
    return loaded;
  }

  list(): LoadedAgentPlugin[] {
    return [...this.plugins.values()];
  }

  get(name: string): LoadedAgentPlugin | undefined {
    return this.plugins.get(name);
  }

  diagnostics(): AgentPluginDiagnostic[] {
    return [
      ...this.list().flatMap((plugin) => plugin.diagnostics),
      ...this.loadFailures.flatMap((failure) => failure.diagnostics),
      ...this.runtimeDiagnostics,
    ];
  }

  addDiagnostic(pluginName: string | undefined, diagnostic: AgentPluginDiagnostic): void {
    if (pluginName === undefined) {
      this.runtimeDiagnostics.push(diagnostic);
      return;
    }
    const plugin = this.plugins.get(pluginName);
    if (!plugin) {
      throw new Error(`plugin ${JSON.stringify(pluginName)} is not loaded`);
    }
    plugin.diagnostics.push(diagnostic);
  }

  skillCatalog(): {
    name: string;
    description: string;
    plugin: string;
    location: string;
  }[] {
    return this.list().flatMap((plugin) =>
      plugin.skills
        .filter((skill) => this.skillOwners.get(skill.name) === plugin.manifest.name)
        .map((skill) => ({
          name: skill.name,
          description: skill.description,
          plugin: plugin.manifest.name,
          location: skill.skillPath,
        })),
    );
  }

  activateSkill(name: string): {
    name: string;
    description: string;
    plugin: string;
    instructions: string;
  } {
    for (const plugin of this.plugins.values()) {
      const skill = plugin.skills.find(
        (candidate) =>
          candidate.name === name && this.skillOwners.get(name) === plugin.manifest.name,
      );
      if (!skill) {
        continue;
      }
      return withSkill(plugin.root, skill.name, (current, fd) => {
        if (
          current.skillPath !== skill.skillPath ||
          !isDeepStrictEqual(current.frontmatter, skill.frontmatter)
        )
          throw new Error("Skill metadata or location changed since discovery");
        return {
          name: skill.name,
          description: skill.description,
          plugin: plugin.manifest.name,
          instructions: readFileSync(fd, "utf8").trim(),
        };
      });
    }
    throw new Error(`agent skill ${JSON.stringify(name)} is not installed`);
  }
}

export class AgentPluginLoader {
  load(inputPath: string): LoadedAgentPlugin {
    const root = realpathSync(path.resolve(inputPath));
    const rootStats = statSync(root);
    if (!rootStats.isDirectory()) {
      throw fatal(root, "plugin root must be a directory");
    }
    const diagnostics: AgentPluginDiagnostic[] = [];
    const manifest = this.loadManifest(root, diagnostics);
    const skills = this.loadSkills(root, diagnostics);
    const mcpServers = this.loadMcp(root, diagnostics);
    const harnessExtension = this.loadHarnessExtension(root, manifest, diagnostics);
    return {
      root,
      manifest,
      skills,
      mcpServers,
      diagnostics,
      ...(harnessExtension ? { harnessExtension } : {}),
    };
  }

  discoverSkills(root: string): { skills: LoadedSkill[]; diagnostics: AgentPluginDiagnostic[] } {
    const diagnostics: AgentPluginDiagnostic[] = [];
    return {
      skills: this.loadSkills(realpathSync(path.resolve(root)), diagnostics),
      diagnostics,
    };
  }

  private loadManifest(root: string, diagnostics: AgentPluginDiagnostic[]): AgentPluginManifest {
    let manifestPath: string;
    try {
      manifestPath = containedFile(root, "plugin.json");
    } catch (error) {
      throw fatal(path.join(root, "plugin.json"), errorMessage(error), diagnostics);
    }
    const raw = parseJson(manifestPath, diagnostics, "plugin", true);
    if (!raw || Array.isArray(raw) || typeof raw !== "object") {
      throw fatal(manifestPath, "plugin.json must contain an object", diagnostics);
    }
    const value = { ...(raw as Record<string, unknown>) };
    const allowed = new Set([
      "$schema",
      "name",
      "version",
      "description",
      "author",
      "homepage",
      "repository",
      "license",
      "keywords",
      "extensions",
    ]);
    for (const key of Object.keys(value)) {
      if (!allowed.has(key)) {
        diagnostics.push({
          severity: "warning",
          component: "plugin",
          code: "unknown-manifest-field",
          path: manifestPath,
          message: `ignored unknown top-level field ${JSON.stringify(key)}`,
        });
        delete value[key];
      }
    }
    if (value.extensions !== undefined && !isRecord(value.extensions)) {
      diagnostics.push({
        severity: "warning",
        component: "plugin",
        code: "invalid-extensions-field",
        path: manifestPath,
        message: "ignored non-object extensions field",
      });
      delete value.extensions;
    }
    const parsed = pluginManifestSchema.safeParse(value);
    if (!parsed.success) {
      throw fatal(manifestPath, `plugin.json is invalid: ${parsed.error.message}`, diagnostics);
    }
    return parsed.data;
  }

  private loadSkills(root: string, diagnostics: AgentPluginDiagnostic[]): LoadedSkill[] {
    const skillsPath = path.join(root, "skills");
    if (!pathExists(skillsPath)) {
      return [];
    }
    let resolvedSkillsPath: string;
    try {
      resolvedSkillsPath = realpathSync(skillsPath);
      if (!isContained(root, resolvedSkillsPath)) {
        throw new Error("skills directory escapes the plugin root");
      }
    } catch (error) {
      diagnostics.push({
        severity: "error",
        component: "skills",
        code: "invalid-skills-location",
        path: skillsPath,
        message: errorMessage(error),
      });
      return [];
    }
    if (!statSync(resolvedSkillsPath).isDirectory()) {
      diagnostics.push({
        severity: "error",
        component: "skills",
        code: "invalid-skills-location",
        path: skillsPath,
        message: "skills must resolve to a directory",
      });
      return [];
    }
    const skills: LoadedSkill[] = [];
    for (const entry of readdirSync(resolvedSkillsPath, {
      withFileTypes: true,
    })) {
      const skillDirectory = path.join(resolvedSkillsPath, entry.name);
      let directoryIsValid = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        try {
          const resolved = realpathSync(skillDirectory);
          directoryIsValid = isContained(root, resolved) && statSync(resolved).isDirectory();
        } catch {
          directoryIsValid = false;
        }
        if (!directoryIsValid) {
          diagnostics.push({
            severity: "error",
            component: "skills",
            code: "invalid-skill-location",
            path: skillDirectory,
            message: "skill directory symlink escapes the plugin root",
          });
        }
      }
      if (!directoryIsValid) {
        continue;
      }
      const skillPath = path.join(skillDirectory, "SKILL.md");
      if (!pathExists(skillPath)) {
        continue;
      }
      try {
        skills.push(withSkill(root, entry.name, (skill) => skill));
      } catch (error) {
        diagnostics.push({
          severity: "error",
          component: "skills",
          code: "invalid-skill",
          path: skillPath,
          message: errorMessage(error),
        });
      }
    }
    return skills;
  }

  private loadMcp(root: string, diagnostics: AgentPluginDiagnostic[]): LoadedMcpServer[] {
    const configPath = path.join(root, "mcp.json");
    if (!pathExists(configPath)) {
      return [];
    }
    let resolved: string;
    try {
      resolved = containedFile(root, "mcp.json");
      if (!statSync(resolved).isFile()) {
        throw new Error("mcp.json must resolve to a regular file");
      }
    } catch (error) {
      diagnostics.push({
        severity: "error",
        component: "mcp",
        code: "invalid-mcp-location",
        path: configPath,
        message: errorMessage(error),
      });
      return [];
    }
    const raw = parseJson(configPath, diagnostics, "mcp", false);
    if (!raw || !isRecord(raw)) {
      return [];
    }
    const parsedConfig = mcpConfigSchema.safeParse(raw);
    if (!parsedConfig.success) {
      diagnostics.push({
        severity: "error",
        component: "mcp",
        code: "invalid-mcp-config",
        path: resolved,
        message: parsedConfig.error.message,
      });
      return [];
    }
    const servers: LoadedMcpServer[] = [];
    for (const [name, value] of Object.entries(parsedConfig.data.mcpServers)) {
      const parsed = parseMcpServer(value, root);
      if (!parsed.ok) {
        diagnostics.push({
          severity: "error",
          component: "mcp",
          code: "invalid-mcp-server",
          path: resolved,
          message: `${name}: ${parsed.message}`,
        });
        continue;
      }
      servers.push({ name, configuration: parsed.value });
    }
    return servers;
  }

  private loadHarnessExtension(
    root: string,
    manifest: AgentPluginManifest,
    diagnostics: AgentPluginDiagnostic[],
  ):
    | (ScrapyardHarnessExtension & {
        root: string;
        promptPaths: string[];
        agentPaths: string[];
      })
    | undefined {
    const namespace = manifest.extensions?.["io.scrapyard.harness"];
    if (!isRecord(namespace)) {
      return undefined;
    }
    const entrypoint = namespace.entrypoint;
    if (typeof entrypoint !== "string" || !entrypoint) {
      diagnostics.push({
        severity: "error",
        component: "extension",
        code: "invalid-scrapyard-extension",
        path: root,
        message: "io.scrapyard.harness requires a relative entrypoint",
      });
      return undefined;
    }
    try {
      const extensionPath = containedFile(root, entrypoint);
      const parsed = harnessExtensionSchema.safeParse(
        JSON.parse(readFileSync(extensionPath, "utf8")),
      );
      if (!parsed.success) {
        throw new Error(parsed.error.message);
      }
      if (parsed.data.messageCodec && manifest.name !== "scrapyard-toon") {
        throw new Error("Only scrapyard-toon may provide the internal message codec");
      }
      if (manifest.name === "scrapyard-toon" && !parsed.data.messageCodec) {
        throw new Error("scrapyard-toon requires a messageCodec declaration");
      }
      if (Boolean(parsed.data.contextManagement) !== (manifest.name === "scrapyard-context"))
        throw new Error(
          "contextManagement belongs only to scrapyard-context and is required there",
        );
      const extensionRoot = path.dirname(extensionPath);
      const promptPaths = parsed.data.prompts.map((relative) =>
        containedFile(extensionRoot, relative),
      );
      const agentPaths = parsed.data.agents.map((relative) =>
        containedFile(extensionRoot, relative),
      );
      for (const filePath of [...promptPaths, ...agentPaths]) {
        if (!statSync(filePath).isFile()) {
          throw new Error(`${filePath} must resolve to a regular file`);
        }
      }
      return {
        ...parsed.data,
        root: extensionRoot,
        promptPaths,
        agentPaths,
      };
    } catch (error) {
      diagnostics.push({
        severity: "error",
        component: "extension",
        code: "invalid-scrapyard-extension",
        path: root,
        message: errorMessage(error),
      });
      return undefined;
    }
  }
}

const maxSkillHeaderBytes = 16 * 1024;

// Even a short skill must not expose any instruction bytes during discovery.
// Leave the descriptor immediately after the closing fence for activation.
function readSkillHeader(fd: number, size: number): SkillFrontmatter {
  const bytes = Buffer.allocUnsafe(Math.min(size, maxSkillHeaderBytes));
  let line = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (readSync(fd, bytes, i, 1, null) !== 1) throw new Error("SKILL.md changed during discovery");
    if (bytes[i] !== 10 && i + 1 !== size) continue;
    const fence = /^---[ \t]*\r?\n?$/.test(bytes.toString("utf8", line, i + 1));
    if (line === 0 && !fence) throw new Error("SKILL.md requires YAML frontmatter");
    if (line > 0 && fence)
      return skillFrontmatterSchema.parse(markdownFrontmatter(bytes.toString("utf8", 0, i + 1)));
    line = i + 1;
  }
  throw new Error("SKILL.md frontmatter must end within 16 KiB");
}

function withSkill<T>(root: string, name: string, use: (skill: LoadedSkill, fd: number) => T): T {
  const relative = path.join("skills", name, "SKILL.md");
  const skillPath = containedFile(root, relative);
  const expected = statSync(skillPath);
  if (!expected.isFile()) throw new Error("SKILL.md must resolve to a regular file");
  const fd = openSync(skillPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = fstatSync(fd);
    if (
      actual.dev !== expected.dev ||
      actual.ino !== expected.ino ||
      containedFile(root, relative) !== skillPath
    )
      throw new Error("SKILL.md changed during discovery");
    const frontmatter = readSkillHeader(fd, actual.size);
    if (frontmatter.name !== name) throw new Error("skill name must match its parent directory");
    return use(
      {
        name,
        description: frontmatter.description,
        directory: path.dirname(skillPath),
        skillPath,
        frontmatter,
      },
      fd,
    );
  } finally {
    closeSync(fd);
  }
}

export function markdownBody(content: string): string {
  const match = content.match(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/);
  return match?.[1]?.trim() ?? content.trim();
}

export function markdownFrontmatter(content: string): Record<string, unknown> {
  const match = content.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match?.[1]) {
    throw new Error("SKILL.md requires YAML frontmatter");
  }
  const parsed = parse(match[1]);
  if (!isRecord(parsed)) {
    throw new Error("SKILL.md frontmatter must be an object");
  }
  return parsed;
}

function parseMcpServer(
  value: unknown,
  pluginRoot: string,
): { ok: true; value: PortableMcpServer } | { ok: false; message: string } {
  if (!isRecord(value) || typeof value.type !== "string") {
    return { ok: false, message: "server must be an object with a type" };
  }
  const parsed =
    value.type === "stdio"
      ? stdioMcpServerSchema.safeParse(value)
      : value.type === "streamable-http"
        ? streamableMcpServerSchema.safeParse(value)
        : value.type === "sse"
          ? sseMcpServerSchema.safeParse(value)
          : undefined;
  if (!parsed) {
    return { ok: false, message: `unsupported transport ${JSON.stringify(value.type)}` };
  }
  if (!parsed.success) {
    return { ok: false, message: parsed.error.message };
  }
  if (parsed.data.type === "stdio") {
    if (/\s/.test(parsed.data.command)) {
      return { ok: false, message: "command must be one executable token" };
    }
    if (parsed.data.command.startsWith("/")) {
      return { ok: false, message: "absolute commands are not portable" };
    }
    if (
      parsed.data.command.startsWith("./") &&
      !containedPathExists(pluginRoot, parsed.data.command)
    ) {
      return { ok: false, message: "plugin-relative command escapes the plugin root" };
    }
    for (const key of Object.keys(parsed.data.env ?? {})) {
      if (key === "PLUGIN_ROOT" || key === "PLUGIN_DATA") {
        return { ok: false, message: `reserved environment variable ${key}` };
      }
    }
    if (parsed.data.cwd && !validConfiguredPath(pluginRoot, parsed.data.cwd)) {
      return { ok: false, message: "cwd does not remain in PLUGIN_ROOT or PLUGIN_DATA" };
    }
  } else {
    if (!validRemoteUrl(parsed.data.url)) {
      return { ok: false, message: "url must be a safe absolute HTTP(S) endpoint" };
    }
    const headerNames = new Set<string>();
    for (const name of Object.keys(parsed.data.headers ?? {})) {
      if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) {
        return { ok: false, message: `invalid header name ${JSON.stringify(name)}` };
      }
      const normalized = name.toLowerCase();
      if (headerNames.has(normalized)) {
        return {
          ok: false,
          message: `duplicate case-insensitive header name ${JSON.stringify(name)}`,
        };
      }
      headerNames.add(normalized);
    }
  }
  return { ok: true, value: parsed.data };
}

function containedFile(root: string, relativePath: string): string {
  const candidate = path.resolve(root, relativePath);
  const resolved = realpathSync(candidate);
  if (!isContained(root, resolved)) {
    throw new Error(`path ${JSON.stringify(relativePath)} escapes the plugin root`);
  }
  return resolved;
}

function containedPathExists(root: string, relativePath: string): boolean {
  try {
    containedFile(root, relativePath);
    return true;
  } catch {
    return false;
  }
}

function validConfiguredPath(root: string, configured: string): boolean {
  if (configured === PLUGIN_DATA_TOKEN || configured.startsWith(`${PLUGIN_DATA_TOKEN}/`)) {
    return !configured.includes("..");
  }
  const relative =
    configured === PLUGIN_ROOT_TOKEN
      ? "."
      : configured.startsWith(`${PLUGIN_ROOT_TOKEN}/`)
        ? configured.slice(`${PLUGIN_ROOT_TOKEN}/`.length)
        : configured.startsWith("./")
          ? configured.slice(2)
          : null;
  if (relative === null || relative.includes("..")) {
    return false;
  }
  return isContained(root, path.resolve(root, relative));
}

function validRemoteUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.hash
    ) {
      return false;
    }
    if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized === "localhost" || normalized === "::1") {
    return true;
  }
  return /^127(?:\.\d{1,3}){3}$/.test(normalized) || normalized === "0:0:0:0:0:0:0:1";
}

function isContained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function pathExists(filePath: string): boolean {
  try {
    lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function parseJson(
  filePath: string,
  diagnostics: AgentPluginDiagnostic[],
  component: "plugin" | "mcp",
  fatalOnError: boolean,
): Record<string, unknown> | null {
  try {
    const decoded = JSON.parse(readFileSync(filePath, "utf8"));
    if (!isRecord(decoded)) {
      throw new Error("JSON root must be an object");
    }
    return decoded;
  } catch (error) {
    if (fatalOnError) {
      throw fatal(filePath, errorMessage(error), diagnostics);
    }
    diagnostics.push({
      severity: "error",
      component,
      code: `invalid-${component}-json`,
      path: filePath,
      message: errorMessage(error),
    });
    return null;
  }
}

function fatal(
  filePath: string,
  message: string,
  diagnostics: AgentPluginDiagnostic[] = [],
): AgentPluginLoadError {
  const diagnostic: AgentPluginDiagnostic = {
    severity: "error",
    component: "plugin",
    code: "invalid-plugin",
    path: filePath,
    message,
  };
  return new AgentPluginLoadError(message, [...diagnostics, diagnostic]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
