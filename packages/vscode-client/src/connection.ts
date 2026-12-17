import { type RpcSocket, ScrapyardRpcClient } from "@scrapyard/client";
import * as vscode from "vscode";
import { WebSocket } from "ws";

const defaultUrl = "ws://127.0.0.1:8080/v1/ws";

export function defaultWebUrl(serverUrl: string) {
  const { hostname, protocol } = new URL(serverUrl);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  const scheme = local && ["http:", "ws:"].includes(protocol) ? "http" : "https";
  return `${scheme}://${hostname}:3080`;
}

function websocketUrl(value: string) {
  const url = new URL(value.trim());
  if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol === "https:") url.protocol = "wss:";
  if (
    !["ws:", "wss:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("請輸入 Harness 服務網址。權杖使用獨立欄位。");
  }
  if (url.pathname === "/") url.pathname = "/v1/ws";
  return url.toString();
}

async function authorized(endpoint: string, token: string): Promise<boolean> {
  let denied = false;
  const client = new ScrapyardRpcClient(endpoint, (url) => {
    const socket = new WebSocket(url, {
      handshakeTimeout: 6000,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    socket.once("error", (e) => {
      denied = /Unexpected server response: (401|403)\b/.test(e.message);
    });
    return socket as unknown as RpcSocket;
  });
  const timeout = setTimeout(() => client.close(), 8000);
  try {
    await client.connect();
    await client.call("session.list", {});
    return true;
  } catch (error) {
    if (denied) return false;
    throw error;
  } finally {
    clearTimeout(timeout);
    client.close();
  }
}

export class HarnessConnection {
  constructor(private readonly secrets: vscode.SecretStorage) {}

  endpoint() {
    return websocketUrl(
      vscode.workspace.getConfiguration("scrapyard").get<string>("serverUrl", defaultUrl),
    );
  }

  async token(endpoint: string) {
    const saved = await this.secrets.get("scrapyard.serverToken:" + endpoint);
    if (saved !== undefined) return saved;
    // Existing settings remain usable at the endpoint configured at the same scope.
    // A repository's serverUrl cannot redirect a user's legacy token to another server.
    const config = vscode.workspace.getConfiguration("scrapyard");
    const keys = config.inspect<string>("apiToken");
    const urls = config.inspect<string>("serverUrl");
    if (endpoint === this.endpoint()) {
      const local = keys?.workspaceFolderValue ?? keys?.workspaceValue;
      if (local !== undefined) return local.trim();
    }
    if (endpoint === websocketUrl(urls?.globalValue ?? defaultUrl))
      return keys?.globalValue?.trim() ?? "";
    return "";
  }

  async configure(): Promise<boolean> {
    const config = vscode.workspace.getConfiguration("scrapyard");
    const current = this.endpoint();
    const value = await vscode.window.showInputBox({
      title: "連線至 Harness",
      prompt: "輸入 Harness 服務網址，例如 http://主機:8080。同機執行可使用預設值。",
      value: current,
      ignoreFocusOut: true,
      validateInput: (input) => {
        try {
          websocketUrl(input);
          return undefined;
        } catch {
          return "請輸入有效的 Harness 網址";
        }
      },
    });
    if (!value) return false;
    const endpoint = websocketUrl(value);
    let token = await this.token(endpoint);
    if (!(await authorized(endpoint, token))) {
      const entered = await vscode.window.showInputBox({
        title: "Harness 存取權杖",
        prompt: "此伺服器需要授權。VS Code 會記住這個連線。",
        password: true,
        ignoreFocusOut: true,
      });
      if (!entered?.trim()) return false;
      token = entered.trim();
      if (!(await authorized(endpoint, token))) throw new Error("伺服器未接受這個權杖。");
    }
    await this.secrets.store("scrapyard.serverToken:" + endpoint, token);
    if (endpoint !== current) {
      const urls = config.inspect<string>("serverUrl");
      const target =
        urls?.workspaceFolderValue !== undefined
          ? vscode.ConfigurationTarget.WorkspaceFolder
          : urls?.workspaceValue !== undefined
            ? vscode.ConfigurationTarget.Workspace
            : vscode.ConfigurationTarget.Global;
      await config.update("serverUrl", endpoint, target);
    }
    return true;
  }
}
