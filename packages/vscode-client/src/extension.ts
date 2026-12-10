import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import path from "node:path";
import { type RpcSocket, type RpcSocketFactory, ScrapyardRpcClient } from "@scrapyard/client";
import {
  ideQuerySchema,
  lspRefactorInputSchema,
  type TaskRoute,
  type TaskStatus,
  taskRouteSchema,
} from "@scrapyard/protocol";
import * as vscode from "vscode";
import { WebSocket } from "ws";

let rpc: ScrapyardRpcClient | null = null;
let sessionId: string | null = null;
const baseDocuments = new Map<string, string>();

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("Scrapyard Harness");
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 20);
  const taskRoute = new TaskRouteProvider();
  status.command = "scrapyard.attachSession";
  status.show();
  renderStatus(status, "disconnected");

  async function ensureConnected(): Promise<ScrapyardRpcClient> {
    if (rpc) {
      return rpc;
    }
    const config = vscode.workspace.getConfiguration("scrapyard");
    const rawUrl = config.get<string>("serverUrl", "ws://127.0.0.1:8080/v1/ws");
    const apiToken = config.get<string>("apiToken", "").trim();
    const serverUrl = apiToken
      ? `${rawUrl}${rawUrl.includes("?") ? "&" : "?"}token=${encodeURIComponent(apiToken)}`
      : rawUrl;
    rpc = new ScrapyardRpcClient(serverUrl, websocketFactory);
    registerNodeCapabilities(rpc);
    rpc.onEvent((event) => {
      output.appendLine(JSON.stringify(event));
      updateTaskRouteFromEvent(taskRoute, event);
    });
    await rpc.connect();
    return rpc;
  }

  async function attachToSession(targetSessionId: string): Promise<void> {
    const client = await ensureConnected();
    sessionId = targetSessionId;
    await client.call("node.register", {
      nodeId: vscode.env.machineId || randomUUID(),
      sessionId,
    });
    const attached = await client.call("session.attach", { sessionId, role: "node" });
    const parsed = taskRouteSchema.safeParse(isRecord(attached) ? attached.taskRoute : undefined);
    if (parsed.success) {
      taskRoute.update(parsed.data);
    }
    output.appendLine(`Attached: ${JSON.stringify(attached)}`);
    renderStatus(status, sessionId);
    void vscode.window.showInformationMessage(
      `Attached to Scrapyard session ${sessionId.slice(0, 8)}`,
    );
  }

  context.subscriptions.push(
    output,
    status,
    taskRoute,
    vscode.window.registerTreeDataProvider("scrapyard.taskRoute", taskRoute),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (!rpc || !sessionId) {
        return;
      }
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const relative = root ? path.relative(root, document.uri.fsPath) : document.uri.fsPath;
      if (relative.startsWith("..")) {
        return;
      }
      void rpc
        .call("node.activity", {
          sessionId,
          kind: "file_saved",
          detail: relative,
        })
        .catch(() => undefined);
    }),
    vscode.commands.registerCommand("scrapyard.attachSession", async () => {
      rpc?.close();
      rpc = null;
      const client = await ensureConnected();
      const listed = await client.call("session.list", {});
      const sessions =
        isRecord(listed) && Array.isArray(listed.sessions) ? listed.sessions.filter(isRecord) : [];
      const items: (vscode.QuickPickItem & { sessionId?: string })[] = sessions.map((item) => ({
        label: `${String(item.repoId ?? "repo")} (${String(item.workflowMode ?? "")}/${String(item.status ?? "")})`,
        description: String(item.id ?? ""),
        sessionId: String(item.id ?? ""),
      }));
      items.push({ label: "$(edit) Paste session UUID manually...", description: "" });
      const picked = await vscode.window.showQuickPick(items, {
        title: "Attach to Scrapyard session",
      });
      if (!picked) {
        return;
      }
      const chosenId =
        picked.sessionId ??
        (await vscode.window.showInputBox({
          title: "Scrapyard session",
          prompt: "Paste the server session UUID",
          ignoreFocusOut: true,
        }));
      if (!chosenId) {
        return;
      }
      await attachToSession(chosenId);
    }),
    vscode.commands.registerCommand("scrapyard.createSession", async () => {
      const client = await ensureConnected();
      const listed = await client.call("session.list", {});
      const repositories =
        isRecord(listed) && Array.isArray(listed.repositories)
          ? listed.repositories.filter((entry): entry is string => typeof entry === "string")
          : [];
      const repoId =
        repositories.length > 0
          ? await vscode.window.showQuickPick(repositories, {
              title: "Select registered Scrapyard repository",
            })
          : await vscode.window.showInputBox({
              title: "Repository ID",
              prompt: "Enter a repository path relative to SCRAPYARD_REPOSITORY_ROOT",
            });
      if (!repoId) {
        return;
      }
      const created = await client.call("session.create", { repoId });
      if (!isRecord(created) || typeof created.id !== "string") {
        throw new Error("server did not return a valid session");
      }
      await attachToSession(created.id);
    }),
    vscode.commands.registerCommand("scrapyard.planSession", async () => {
      const client = requireSession();
      const objective = await vscode.window.showInputBox({
        title: "Generate PlanSpec",
        prompt: "Describe the coding objective for this session",
        ignoreFocusOut: true,
      });
      if (!objective) {
        return;
      }
      const plan = await client.call("session.plan", { sessionId, objective });
      output.appendLine(`PlanSpec: ${JSON.stringify(plan)}`);
      void vscode.window.showInformationMessage("PlanSpec generated and awaiting approval.");
    }),
    vscode.commands.registerCommand("scrapyard.actSession", async () => {
      const client = requireSession();
      const result = await client.call("session.act", { sessionId });
      output.appendLine(`ACT result: ${JSON.stringify(result)}`);
      void vscode.window.showInformationMessage("Scrapyard ACT execution finished.");
    }),
    vscode.commands.registerCommand("scrapyard.syncToWorkspace", async () => {
      const client = requireSession();
      const synced = await client.call("session.sync_to_node", { sessionId });
      output.appendLine(`Sync result: ${JSON.stringify(synced)}`);
      void vscode.window.showInformationMessage("Scrapyard remote sync completed.");
    }),
    vscode.commands.registerCommand("scrapyard.steerSession", async () => {
      const client = requireSession();
      const content = await vscode.window.showInputBox({
        title: "Steer active Scrapyard session",
        prompt: "Enter a short correction or new constraint",
      });
      if (content) {
        await client.call("session.steer", { sessionId, content });
      }
    }),
    vscode.commands.registerCommand("scrapyard.queuePrompt", async () => {
      const client = requireSession();
      const content = await vscode.window.showInputBox({
        title: "Queue follow-up prompt (non-interrupting)",
        prompt: "Runs automatically after the current task finishes",
      });
      if (content) {
        await client.call("session.queue.add", { sessionId, content, sourceClient: "VSCODE" });
        void vscode.window.showInformationMessage("Queued follow-up prompt.");
      }
    }),
    vscode.commands.registerCommand("scrapyard.pauseSession", async () => {
      const client = requireSession();
      await client.call("session.pause", { sessionId });
      void vscode.window.showInformationMessage("Scrapyard session paused at next safe boundary.");
    }),
    vscode.commands.registerCommand("scrapyard.continueSession", async () => {
      const client = requireSession();
      const result = await client.call("session.continue", { sessionId });
      output.appendLine(`Continue result: ${JSON.stringify(result)}`);
      void vscode.window.showInformationMessage("Scrapyard session resumed / continued.");
    }),
    vscode.commands.registerCommand("scrapyard.stopSession", async () => {
      const client = requireSession();
      await client.call("session.stop", { sessionId });
      void vscode.window.showInformationMessage("Stop signal sent to Scrapyard session.");
    }),
    vscode.commands.registerCommand("scrapyard.retryTasks", async () => {
      const client = requireSession();
      const result = await client.call("session.retry", {
        sessionId,
        bumpThinking: true,
        execute: true,
      });
      output.appendLine(`Retry result: ${JSON.stringify(result)}`);
      void vscode.window.showInformationMessage("Retried blocked tasks with bumped thinking.");
    }),
    vscode.commands.registerCommand("scrapyard.answerNow", async () => {
      const client = requireSession();
      await client.call("session.answer_now", { sessionId });
      void vscode.window.showInformationMessage(
        "Answer Now requested — interrupting thinking to produce immediate answer.",
      );
    }),
    vscode.commands.registerCommand("scrapyard.setThinkingLevel", async () => {
      const client = requireSession();
      const level = await vscode.window.showQuickPick(["off", "low", "medium", "high", "max"], {
        title: "Select Scrapyard Thinking Level",
      });
      if (level) {
        await client.call("session.set_thinking", { sessionId, level });
        void vscode.window.showInformationMessage(`Thinking level set to ${level}.`);
      }
    }),
    vscode.commands.registerCommand("scrapyard.moreThinking", async () => {
      const client = requireSession();
      const note = await vscode.window.showInputBox({
        title: "More Thinking +",
        prompt: "Optional focus hint (leave empty to step up thinking level & budget)",
      });
      const state = await client.call("session.more_thinking", {
        sessionId,
        ...(note?.trim() ? { note: note.trim() } : {}),
      });
      output.appendLine(`More Thinking: ${JSON.stringify(state)}`);
      void vscode.window.showInformationMessage("Boosted thinking level & reasoning budget.");
    }),
    vscode.commands.registerCommand("scrapyard.toggleUltracode", async () => {
      const client = requireSession();
      const current = await client.call("session.controls", { sessionId });
      const currentlyEnabled = isRecord(current) && current.ultracode === true;
      const result = await client.call("session.ultracode", {
        sessionId,
        enabled: !currentlyEnabled,
      });
      output.appendLine(`UltraCode: ${JSON.stringify(result)}`);
      void vscode.window.showInformationMessage(
        currentlyEnabled
          ? "UltraCode mode disabled."
          : "UltraCode mode enabled (max thinking + thorough).",
      );
    }),
    vscode.commands.registerCommand("scrapyard.compactSession", async () => {
      const client = requireSession();
      const result = await client.call("session.compact", { sessionId });
      output.appendLine(`Compact: ${JSON.stringify(result)}`);
      void vscode.window.showInformationMessage("Session working state compacted.");
    }),
    vscode.commands.registerCommand("scrapyard.approvePlan", async () => {
      await requireSession().call("approval.resolve", {
        sessionId,
        approved: true,
      });
    }),
    vscode.commands.registerCommand("scrapyard.restoreCheckpoint", async () => {
      const checkpointSha = await vscode.window.showInputBox({
        title: "Restore Scrapyard checkpoint",
        prompt: "Paste the checkpoint commit SHA",
      });
      if (checkpointSha) {
        await requireSession().call("checkpoint.restore", {
          sessionId,
          checkpointSha,
        });
      }
    }),
    vscode.workspace.registerTextDocumentContentProvider("scrapyard-base", {
      provideTextDocumentContent: (uri) => baseDocuments.get(uri.path) ?? "",
    }),
  );
}

export function deactivate(): void {
  rpc?.close();
}

function registerNodeCapabilities(client: ScrapyardRpcClient): void {
  client.registerMethod("node.ide_query", async (params) => {
    const query = ideQuerySchema.parse(params);
    if (query.operation === "getDiagnostics") {
      const byUri = query.uri
        ? [
            {
              uri: vscode.Uri.parse(query.uri),
              diagnostics: vscode.languages.getDiagnostics(vscode.Uri.parse(query.uri)),
            },
          ]
        : vscode.languages.getDiagnostics().map(([uri, diagnostics]) => ({ uri, diagnostics }));
      return {
        operation: query.operation,
        diagnostics: byUri.map(({ uri, diagnostics }) => ({
          uri: uri.toString(),
          diagnostics: diagnostics.map((entry) => ({
            message: entry.message,
            severity: entry.severity,
            range: serializeRange(entry.range),
            code: typeof entry.code === "object" ? entry.code.value : entry.code,
            source: entry.source,
          })),
        })),
      };
    }
    const uri = vscode.Uri.parse(query.uri);
    const position = new vscode.Position(query.line, query.character);
    if (query.operation === "getDefinition") {
      const definitions = await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeDefinitionProvider",
        uri,
        position,
      );
      return {
        operation: query.operation,
        definitions: (definitions ?? []).map(serializeLocation),
      };
    }
    if (query.operation === "findReferences") {
      const locations = await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeReferenceProvider",
        uri,
        position,
      );
      return {
        operation: query.operation,
        locations: (locations ?? []).map(serializeLocation),
      };
    }
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      uri,
      position,
    );
    return {
      operation: query.operation,
      hovers: (hovers ?? []).map((hover) => ({
        range: hover.range ? serializeRange(hover.range) : null,
        contents: hover.contents.map(hoverContent),
      })),
    };
  });

  client.registerMethod("node.lsp_refactor", async (params) => {
    const input = lspRefactorInputSchema.parse(params);
    const uri = input.filePath.startsWith("file:")
      ? vscode.Uri.parse(input.filePath)
      : vscode.Uri.joinPath(
          vscode.workspace.workspaceFolders?.[0]?.uri ?? workspaceUri(),
          input.filePath,
        );
    if (input.action === "rename_symbol") {
      const edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit>(
        "vscode.executeDocumentRenameProvider",
        uri,
        new vscode.Position(input.line ?? 0, input.character ?? 0),
        input.newName,
      );
      if (!edit) {
        throw new Error("VS Code did not provide a rename edit");
      }
      const applied = await vscode.workspace.applyEdit(edit);
      if (!applied) {
        throw new Error("VS Code rejected the rename edit");
      }
      return {
        action: input.action,
        files: edit.entries().map(([entryUri]) => entryUri.toString()),
      };
    }
    const line = input.line ?? 0;
    const character = input.character ?? 0;
    const range = new vscode.Range(line, character, line, character);
    const kind =
      input.action === "organize_imports"
        ? vscode.CodeActionKind.SourceOrganizeImports
        : vscode.CodeActionKind.QuickFix;
    const actions =
      (await vscode.commands.executeCommand<vscode.CodeAction[]>(
        "vscode.executeCodeActionProvider",
        uri,
        range,
        kind.value,
      )) ?? [];
    const action =
      input.action === "apply_quick_fix"
        ? actions.find(
            (candidate) =>
              !input.fixTitleMatch ||
              candidate.title.toLowerCase().includes(input.fixTitleMatch.toLowerCase()),
          )
        : actions[0];
    if (!action) {
      throw new Error("VS Code did not provide a matching code action");
    }
    if (action.edit) {
      const applied = await vscode.workspace.applyEdit(action.edit);
      if (!applied) {
        throw new Error("VS Code rejected the code action edit");
      }
    }
    if (action.command) {
      await vscode.commands.executeCommand(
        action.command.command,
        ...(action.command.arguments ?? []),
      );
    }
    return {
      action: input.action,
      title: action.title,
      files: action.edit?.entries().map(([entryUri]) => entryUri.toString()) ?? [],
    };
  });

  client.registerMethod("node.apply_patch", async (params) => {
    const patch = requiredString(params, "patch");
    assertNoSuppression(patch);
    const approved = await vscode.window.showWarningMessage(
      "Scrapyard requested an apply_patch operation in this workspace.",
      { modal: true },
      "Apply",
    );
    if (approved !== "Apply") {
      throw new Error("apply_patch was rejected by the VS Code user");
    }
    const cwd = workspaceRoot();
    const check = await runProcess("git", ["apply", "--check", "--binary", "-"], cwd, patch);
    if (check.exitCode !== 0) {
      throw new Error(check.stderr);
    }
    const applied = await runProcess("git", ["apply", "--binary", "-"], cwd, patch);
    if (applied.exitCode !== 0) {
      throw new Error(applied.stderr);
    }
    const hygiene = await runLocalHygiene(cwd);
    await showNativeDiff(cwd);
    return { ok: true, hygiene };
  });

  client.registerMethod("node.exec_sandbox", async (params) => {
    const argv = params.argv;
    if (!Array.isArray(argv) || !argv.every((value) => typeof value === "string")) {
      throw new Error("argv must be an array of strings");
    }
    const approved = await vscode.window.showWarningMessage(
      `Scrapyard requested: ${argv.join(" ")}`,
      { modal: true },
      "Run",
    );
    if (approved !== "Run") {
      throw new Error("command was rejected by the VS Code user");
    }
    return runProcess(argv[0] ?? "", argv.slice(1), workspaceRoot());
  });
}

const websocketFactory: RpcSocketFactory = (url) => new WebSocket(url) as unknown as RpcSocket;

function requireSession(): ScrapyardRpcClient {
  if (!rpc || !sessionId) {
    throw new Error("no Scrapyard session is attached");
  }
  return rpc;
}

function workspaceRoot(): string {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    throw new Error("VS Code has no workspace folder");
  }

  return folder.uri.fsPath;
}

function workspaceUri(): vscode.Uri {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    throw new Error("VS Code has no workspace folder");
  }
  return folder.uri;
}

async function runProcess(
  command: string,
  args: string[],
  cwd: string,
  stdin?: string,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  if (!command) {
    throw new Error("command cannot be empty");
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (data: Buffer) => stdout.push(data));
    child.stderr.on("data", (data: Buffer) => stderr.push(data));
    child.once("error", reject);
    child.once("close", (exitCode) => {
      resolve({
        exitCode: exitCode ?? 1,
        stdout: Buffer.concat(stdout).toString(),
        stderr: Buffer.concat(stderr).toString(),
      });
    });
    child.stdin.end(stdin);
  });
}

function renderStatus(status: vscode.StatusBarItem, state: string): void {
  status.text = state === "disconnected" ? "$(rocket) Scrapyard" : `$(rocket) ${state.slice(0, 8)}`;
}

function serializeRange(range: vscode.Range): unknown {
  return {
    start: { line: range.start.line, character: range.start.character },
    end: { line: range.end.line, character: range.end.character },
  };
}

function serializeLocation(location: vscode.Location): unknown {
  return {
    uri: location.uri.toString(),
    range: serializeRange(location.range),
  };
}

function hoverContent(content: vscode.MarkdownString | vscode.MarkedString): unknown {
  if (typeof content === "string") {
    return content;
  }
  if (content instanceof vscode.MarkdownString) {
    return content.value;
  }
  return String(content.value);
}

function requiredString(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== "string" || !value) {
    throw new Error(`parameter ${JSON.stringify(key)} must be a string`);
  }
  return value;
}

async function runLocalHygiene(
  cwd: string,
): Promise<{ adapter: "biome" | "none"; fixedFiles: string[] }> {
  const changed = await runProcess(
    "git",
    ["ls-files", "-m", "-o", "--exclude-standard", "-z"],
    cwd,
  );
  if (changed.exitCode !== 0) {
    throw new Error(changed.stderr);
  }
  const files = changed.stdout.split("\0").filter(Boolean);
  if (files.length === 0) {
    return { adapter: "none", fixedFiles: [] };
  }
  const executable = path.join(
    cwd,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "biome.cmd" : "biome",
  );
  try {
    await access(executable);
  } catch {
    return { adapter: "none", fixedFiles: [] };
  }
  const checked = await runProcess(
    executable,
    ["check", "--write", "--no-errors-on-unmatched", ...files],
    cwd,
  );
  if (checked.exitCode !== 0) {
    throw new Error(checked.stderr.trim() || checked.stdout.trim() || "Biome hygiene failed");
  }
  return { adapter: "biome", fixedFiles: files };
}

async function showNativeDiff(cwd: string): Promise<void> {
  const changed = await runProcess(
    "git",
    ["ls-files", "-m", "-o", "--exclude-standard", "-z"],
    cwd,
  );
  if (changed.exitCode !== 0) {
    throw new Error(changed.stderr);
  }
  const files = changed.stdout.split("\0").filter(Boolean).slice(0, 4);
  for (const relativePath of files) {
    if (
      path.posix.isAbsolute(relativePath) ||
      path.posix.normalize(relativePath).startsWith("../")
    ) {
      continue;
    }
    const previous = await runProcess("git", ["show", `HEAD:${relativePath}`], cwd);
    const baseUri = vscode.Uri.from({
      scheme: "scrapyard-base",
      path: `/${relativePath}`,
      query: randomUUID(),
    });
    baseDocuments.set(baseUri.path, previous.exitCode === 0 ? previous.stdout : "");
    const currentUri = vscode.Uri.file(path.join(cwd, relativePath));
    await vscode.commands.executeCommand(
      "vscode.diff",
      baseUri,
      currentUri,
      `Scrapyard: ${relativePath}`,
    );
  }
}

class TaskRouteProvider implements vscode.TreeDataProvider<TaskRouteItem> {
  private route: TaskRoute | null = null;
  private readonly changed = new vscode.EventEmitter<TaskRouteItem | undefined | null>();
  readonly onDidChangeTreeData = this.changed.event;

  update(route: TaskRoute): void {
    this.route = route;
    this.changed.fire(undefined);
  }

  dispose(): void {
    this.changed.dispose();
  }

  getTreeItem(element: TaskRouteItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: TaskRouteItem): TaskRouteItem[] {
    if (!this.route) {
      const item = new TaskRouteItem("Attach a Scrapyard session to see its task route", "info");
      return [item];
    }
    if (!element) {
      const summary = new TaskRouteItem(this.route.objective ?? "Scrapyard Task Route", "summary");
      summary.description = `${this.route.workflowMode} / ${this.route.status}`;
      summary.tooltip = `${this.route.steps.length} planned steps`;
      return [summary, ...this.route.steps.map((step) => TaskRouteItem.step(step))];
    }
    if (!element.stepId || !this.route) {
      return [];
    }
    const assigned = this.route.steps.find((step) => step.id === element.stepId)?.assignedRunId;
    if (!assigned) {
      return [];
    }
    return this.route.agentRuns
      .filter((run) => run.id === assigned || run.parentRunId === assigned)
      .map((run) => TaskRouteItem.run(run.role, run.status, run.wallTimeMs));
  }
}

class TaskRouteItem extends vscode.TreeItem {
  constructor(
    label: string,
    kind: "summary" | "task" | "run" | "info",
    readonly stepId?: string,
  ) {
    super(
      label,
      kind === "task"
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
  }

  static step(step: TaskRoute["steps"][number]): TaskRouteItem {
    const item = new TaskRouteItem(step.title, "task", step.id);
    item.description = step.assignedRunId
      ? `${step.status} / ${step.assignedRunId.slice(0, 8)}`
      : step.status;
    item.iconPath = new vscode.ThemeIcon(statusIcon(step.status));
    item.tooltip = [
      `Status: ${step.status}`,
      `Attempt: ${step.attempt}`,
      `Verification: ${step.verification ?? "not declared"}`,
      step.dependencies.length > 0
        ? `Depends on: ${step.dependencies.join(", ")}`
        : "No dependencies",
      step.error ? `Error: ${step.error}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    return item;
  }

  static run(role: string, status: string, wallTimeMs: number): TaskRouteItem {
    const item = new TaskRouteItem(`${role}: ${status}`, "run");
    item.description = `${wallTimeMs} ms`;
    item.iconPath = new vscode.ThemeIcon(
      status === "completed" ? "check" : status === "failed" ? "error" : "sync~spin",
    );
    return item;
  }
}

function statusIcon(status: TaskStatus): string {
  if (status === "DONE") {
    return "check";
  }
  if (status === "IN_PROGRESS") {
    return "sync~spin";
  }
  if (status === "BLOCKED") {
    return "error";
  }
  return "circle-outline";
}

function updateTaskRouteFromEvent(provider: TaskRouteProvider, event: unknown): void {
  if (!isRecord(event) || !isRecord(event.payload)) {
    return;
  }
  const route = taskRouteSchema.safeParse(event.payload.taskRoute);
  if (route.success) {
    provider.update(route.data);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertNoSuppression(patch: string): void {
  const forbidden = [
    "@ts-ignore",
    "@ts-nocheck",
    "@ts-expect-error",
    "eslint-disable",
    "biome-ignore",
    "# noqa",
    "# type: ignore",
  ];
  const addedLines = patch
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"));
  const violation = forbidden.find((marker) => addedLines.some((line) => line.includes(marker)));
  if (violation) {
    throw new Error(`new suppression marker ${JSON.stringify(violation)} is blocked`);
  }
}
