import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ToolScope } from "@scrapyard/plugins";
import { HARNESS_VERSION, type IdeQuery, portableProjectPath } from "@scrapyard/protocol";
import {
  createMessageConnection,
  type MessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-jsonrpc/node";
import type {
  Diagnostic,
  DidOpenTextDocumentParams,
  PublishDiagnosticsParams,
} from "vscode-languageserver-protocol";
import {
  DefinitionRequest,
  DidOpenTextDocumentNotification,
  ExitNotification,
  HoverRequest,
  InitializedNotification,
  InitializeRequest,
  PublishDiagnosticsNotification,
  ReferencesRequest,
  ShutdownRequest,
} from "vscode-languageserver-protocol";
import { scriptLanguage } from "../code-search/script-files.js";
import type { EventStore } from "../store/event-store.js";
import { sanitizedChildEnv } from "../terminal/env.js";
import { offlineCommand } from "../terminal/offline.js";
import type { LspProvider } from "./registry.js";

const PLUGIN_ROOT_TOKEN = "$" + "{PLUGIN_ROOT}";
const PLUGIN_DATA_TOKEN = "$" + "{PLUGIN_DATA}";

export type StdioLspProviderOptions = {
  id: string;
  languages: string[];
  operations: IdeQuery["operation"][];
  priority: number;
  command: string;
  args: string[];
  pluginRoot: string;
  pluginDataDir: string;
  environment?: Record<string, string>;
};

type ClientState = {
  child: ChildProcessWithoutNullStreams;
  connection: MessageConnection;
  opened: Map<string, { version: number; text: string; languageId: string }>;
  diagnostics: Map<string, Diagnostic[]>;
  diagnosticWaiters: Map<
    string,
    {
      resolve: (value: Diagnostic[]) => void;
      reject: (reason: unknown) => void;
      timeout: NodeJS.Timeout;
    }
  >;
};

export class StdioLspProvider implements LspProvider {
  readonly id: string;
  readonly kind = "stdio" as const;
  readonly languages: string[];
  readonly operations: IdeQuery["operation"][];
  readonly priority: number;
  private readonly clients = new Map<string, ClientState>();

  constructor(
    private readonly options: StdioLspProviderOptions,
    private readonly store: EventStore,
  ) {
    this.id = options.id;
    this.languages = options.languages;
    this.operations = options.operations;
    this.priority = options.priority;
  }

  available(query: IdeQuery) {
    return !!query.uri;
  }

  async invoke(
    query: IdeQuery,
    scope: ToolScope,
    context: { language?: string },
  ): Promise<unknown> {
    const worktreePath = this.worktree(scope);
    if (!query.uri) {
      throw new Error("stdio LSP queries require a file URI");
    }
    await documentFile(worktreePath, query.uri);
    const client = await this.client(scope.sessionId, worktreePath);
    const { uri, languageId } = await this.openDocument(
      client,
      worktreePath,
      query.uri,
      context.language,
    );
    if (query.operation === "getDiagnostics") {
      return this.diagnostics(client, uri, languageId);
    }
    if (query.operation === "hoverType") {
      return client.connection.sendRequest(HoverRequest.type, {
        textDocument: { uri },
        position: { line: query.line, character: query.character },
      });
    }
    if (query.operation === "getDefinition") {
      return client.connection.sendRequest(DefinitionRequest.type, {
        textDocument: { uri },
        position: { line: query.line, character: query.character },
      });
    }
    return client.connection.sendRequest(ReferencesRequest.type, {
      textDocument: { uri },
      position: { line: query.line, character: query.character },
      context: { includeDeclaration: true },
    });
  }

  async close(): Promise<void> {
    await Promise.all([...this.clients.values()].map((state) => this.closeClient(state)));
    this.clients.clear();
  }

  private async client(sessionId: string, worktreePath: string): Promise<ClientState> {
    const key = `${this.id}:${sessionId}:${worktreePath}`;
    const existing = this.clients.get(key);
    if (existing) {
      return existing;
    }
    await fs.mkdir(this.options.pluginDataDir, { recursive: true });
    const command = resolveCommand(this.options.pluginRoot, this.options.command);
    const [program, ...args] = offlineCommand(
      command,
      this.options.args.map((argument) =>
        expandPluginPlaceholders(argument, this.options.pluginRoot, this.options.pluginDataDir),
      ),
    );
    const child = spawn(program, args, {
      cwd: worktreePath,
      env: {
        ...sanitizedChildEnv(),
        ...expandedEnvironment(
          this.options.environment,
          this.options.pluginRoot,
          this.options.pluginDataDir,
        ),
        PLUGIN_ROOT: this.options.pluginRoot,
        PLUGIN_DATA: this.options.pluginDataDir,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const connection = createMessageConnection(
      new StreamMessageReader(child.stdout),
      new StreamMessageWriter(child.stdin),
    );
    const state: ClientState = {
      child,
      connection,
      opened: new Map(),
      diagnostics: new Map(),
      diagnosticWaiters: new Map(),
    };
    connection.onNotification(
      PublishDiagnosticsNotification.type,
      (params: PublishDiagnosticsParams) => {
        state.diagnostics.set(params.uri, params.diagnostics);
        const waiter = state.diagnosticWaiters.get(params.uri);
        if (waiter) {
          clearTimeout(waiter.timeout);
          state.diagnosticWaiters.delete(params.uri);
          waiter.resolve(params.diagnostics);
        }
      },
    );
    connection.listen();
    try {
      await connection.sendRequest(InitializeRequest.type, {
        processId: process.pid,
        clientInfo: { name: "scrapyard-harness", version: HARNESS_VERSION },
        rootUri: pathToFileURL(worktreePath).href,
        workspaceFolders: [
          { uri: pathToFileURL(worktreePath).href, name: path.basename(worktreePath) },
        ],
        capabilities: {
          textDocument: {
            publishDiagnostics: {},
            hover: {},
            references: {},
            diagnostic: {
              dynamicRegistration: true,
              relatedDocumentSupport: true,
            },
          },
        },
      });
      await connection.sendNotification(InitializedNotification.type, {});
      this.clients.set(key, state);
      return state;
    } catch (error) {
      connection.dispose();
      child.kill("SIGTERM");
      throw new Error(
        `LSP provider ${JSON.stringify(this.id)} failed to initialize: ${errorMessage(error)}`,
      );
    }
  }

  private async openDocument(
    state: ClientState,
    worktreePath: string,
    documentUri: string,
    requestedLanguage: string | undefined,
  ): Promise<{ uri: string; languageId: string }> {
    const file = await documentFile(worktreePath, documentUri);
    const text = await fs.readFile(file, "utf8");
    const languageId = requestedLanguage ?? inferLanguage(file, this.options.languages);
    const uri = pathToFileURL(file).href;
    const existing = state.opened.get(uri);
    if (existing?.text === text && existing.languageId === languageId) {
      return { uri, languageId };
    }
    if (existing) {
      await state.connection.sendNotification("textDocument/didChange", {
        textDocument: { uri, version: existing.version + 1 },
        contentChanges: [{ text }],
      });
      state.opened.set(uri, {
        version: existing.version + 1,
        text,
        languageId,
      });
      return { uri, languageId };
    }
    const params: DidOpenTextDocumentParams = {
      textDocument: {
        uri,
        languageId,
        version: 1,
        text,
      },
    };
    await state.connection.sendNotification(DidOpenTextDocumentNotification.type, params);
    state.opened.set(uri, { version: 1, text, languageId });
    return { uri, languageId };
  }

  private async diagnostics(
    state: ClientState,
    uri: string,
    _languageId: string,
  ): Promise<Diagnostic[]> {
    const previous = state.diagnostics.get(uri);
    const waiter = this.waitForDiagnostics(state, uri);
    let pullError: unknown;
    try {
      const report = await state.connection.sendRequest("textDocument/diagnostic", {
        textDocument: { uri },
      });
      if (report && typeof report === "object" && "items" in report) {
        const items = (report as { items: Diagnostic[] }).items;
        this.resolveDiagnosticWaiter(state, uri, items);
        return items;
      }
    } catch (error) {
      pullError = error;
    }
    if (previous) {
      this.resolveDiagnosticWaiter(state, uri, previous);
      return previous;
    }
    try {
      return await waiter;
    } catch (pushError) {
      throw new Error(
        `LSP diagnostic pull failed (${errorMessage(
          pullError,
        )}) and no publishDiagnostics result arrived (${errorMessage(pushError)})`,
      );
    }
  }

  private waitForDiagnostics(state: ClientState, uri: string): Promise<Diagnostic[]> {
    const existing = state.diagnosticWaiters.get(uri);
    if (existing) {
      clearTimeout(existing.timeout);
    }
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        state.diagnosticWaiters.delete(uri);
        reject(new Error(`LSP diagnostics timed out for ${uri}`));
      }, 5_000);
      timeout.unref();
      state.diagnosticWaiters.set(uri, { resolve, reject, timeout });
    });
  }

  private resolveDiagnosticWaiter(state: ClientState, uri: string, value: Diagnostic[]): void {
    const waiter = state.diagnosticWaiters.get(uri);
    if (!waiter) {
      return;
    }
    clearTimeout(waiter.timeout);
    state.diagnosticWaiters.delete(uri);
    waiter.resolve(value);
  }

  private worktree(scope: ToolScope): string {
    const run = this.store.getAgentRun(scope.agentRunId);
    if (run.sessionId !== scope.sessionId || !run.worktreePath) {
      throw new Error(`agent run ${scope.agentRunId} has no worktree`);
    }
    return run.worktreePath;
  }

  private async closeClient(state: ClientState): Promise<void> {
    for (const waiter of state.diagnosticWaiters.values()) {
      clearTimeout(waiter.timeout);
      waiter.reject(new Error("LSP provider closed"));
    }
    state.diagnosticWaiters.clear();
    try {
      await state.connection.sendRequest(ShutdownRequest.type);
      await state.connection.sendNotification(ExitNotification.type);
    } catch {
      state.child.kill("SIGTERM");
    }
    state.connection.dispose();
  }
}

function resolveCommand(pluginRoot: string, command: string): string {
  if (!command.startsWith("./")) {
    return command;
  }
  return path.resolve(pluginRoot, command.slice(2));
}

function expandedEnvironment(
  environment: Record<string, string> | undefined,
  pluginRoot: string,
  pluginDataDir: string,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(environment ?? {}).map(([key, value]) => [
      key,
      expandPluginPlaceholders(value, pluginRoot, pluginDataDir),
    ]),
  );
}

function expandPluginPlaceholders(
  value: string,
  pluginRoot: string,
  pluginDataDir: string,
): string {
  return value
    .replaceAll(PLUGIN_ROOT_TOKEN, pluginRoot)
    .replaceAll(PLUGIN_DATA_TOKEN, pluginDataDir);
}

function inferLanguage(file: string, configured: string[]): string {
  const extension = path.extname(file).toLowerCase();
  const byExtension: Record<string, string> = {
    ".py": "python",
    ".go": "go",
    ".rs": "rust",
    ".java": "java",
  };
  const script = scriptLanguage(file);
  const inferred =
    script === "tsx"
      ? "typescriptreact"
      : script === "jsx"
        ? "javascriptreact"
        : (script ?? byExtension[extension]);
  if (inferred && (configured.includes("*") || configured.includes(inferred))) {
    return inferred;
  }
  return configured.find((language) => language !== "*") ?? "plaintext";
}

// Check before starting a language server and again after its async startup.
async function documentFile(worktreePath: string, uri: string) {
  const url = new URL(uri);
  if (url.protocol !== "file:" || url.host || url.search || url.hash)
    throw new Error("Invalid LSP file URI");
  const root = await fs.realpath(worktreePath);
  const file = fileURLToPath(url);
  const target = path.relative(root, file).split(path.sep).join("/");
  if (!portableProjectPath(target) || (await fs.realpath(file)) !== file)
    throw new Error("LSP document escapes the session worktree");
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Not a project document");
  return file;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
