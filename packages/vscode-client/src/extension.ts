import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { type RpcSocket, type RpcSocketFactory, ScrapyardRpcClient } from "@scrapyard/client";
import { ideQuerySchema } from "@scrapyard/protocol";
import * as vscode from "vscode";
import { WebSocket } from "ws";

let rpc: ScrapyardRpcClient | null = null;
let sessionId: string | null = null;
const baseDocuments = new Map<string, string>();

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("Scrapyard Harness");
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 20);
  status.command = "scrapyard.attachSession";
  status.show();
  renderStatus(status, "disconnected");

  context.subscriptions.push(
    output,
    status,
    vscode.commands.registerCommand("scrapyard.attachSession", async () => {
      sessionId =
        (await vscode.window.showInputBox({
          title: "Scrapyard session",
          prompt: "Paste the server session UUID",
          ignoreFocusOut: true,
        })) ?? null;
      if (!sessionId) {
        return;
      }
      const serverUrl = vscode.workspace
        .getConfiguration("scrapyard")
        .get<string>("serverUrl", "ws://127.0.0.1:8080/v1/ws");
      rpc?.close();
      rpc = new ScrapyardRpcClient(serverUrl, websocketFactory);
      registerNodeCapabilities(rpc);
      rpc.onEvent((event) => output.appendLine(JSON.stringify(event)));
      await rpc.connect();
      await rpc.call("node.register", {
        nodeId: vscode.env.machineId || randomUUID(),
        sessionId,
      });
      const attached = await rpc.call("session.attach", { sessionId });
      output.appendLine(`Attached: ${JSON.stringify(attached)}`);
      renderStatus(status, sessionId);
      void vscode.window.showInformationMessage(
        `Attached to Scrapyard session ${sessionId.slice(0, 8)}`,
      );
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

  client.registerMethod("node.apply_patch", async (params) => {
    const patch = requiredString(params, "patch");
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
    await showNativeDiff(cwd);
    return { ok: true };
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

async function showNativeDiff(cwd: string): Promise<void> {
  const changed = await runProcess("git", ["diff", "--name-only", "-z"], cwd);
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
