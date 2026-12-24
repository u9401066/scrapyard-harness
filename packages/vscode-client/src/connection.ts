import { X509Certificate } from "node:crypto";
import { type RpcSocket, ScrapyardRpcClient } from "@scrapyard/client";
import { sessionParamsSchema } from "@scrapyard/protocol";
import * as vscode from "vscode";
import { WebSocket } from "ws";

const defaultUrl = "ws://127.0.0.1:8080/v1/ws";

export function defaultWebUrl(serverUrl: string) {
  const { hostname, protocol } = new URL(serverUrl);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  const scheme = local && ["http:", "ws:"].includes(protocol) ? "http" : "https";
  return `${scheme}://${hostname}:3080`;
}

/** The Web origin selects its installed renderer and retains the same session through pairing. */
export function workspaceLink(
  origin: string,
  id: string,
  view?: "recipes" | "workflow" | "promote",
) {
  const target = new URL("/", origin);
  if (!["https:", "http:"].includes(target.protocol) || target.username || target.password)
    throw new Error("Expected a web origin without embedded credentials");
  target.searchParams.set("session", id);
  if (view === "workflow" || view === "promote") target.searchParams.set("view", view);
  if (view === "recipes") {
    target.searchParams.set("view", "settings");
    target.searchParams.set("section", "recipes");
  }
  return target.href;
}

// A WSS gateway can publish the IDE and Web on one origin while the server
// advertises an address reachable only from the internal network.
export function workspaceOrigin(endpoint: string, advertised: string, configured?: string) {
  if (configured) return configured;
  const server = new URL(endpoint);
  if (
    server.protocol === "wss:" &&
    (!server.port || server.port === "3080") &&
    (!advertised || new URL(advertised).hostname !== server.hostname)
  ) {
    return "https://" + server.host;
  }
  return advertised || defaultWebUrl(endpoint);
}

const endpointHint =
  "請輸入 Harness 根網址或 /v1/ws，遠端使用 https 或 wss。請勿貼上 Orca 頁面、配對碼或權杖。";

function websocketUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const raw = value.trim();
  // Reject credentials, even empty query/fragment delimiters, and paths that
  // URL normalization could silently turn into a valid endpoint.
  if (!/^(?:https?|wss?):\/\/[^\s@%?#/\\]+(?:\/|\/v1\/ws)?$/i.test(raw) || !URL.canParse(raw))
    return;
  const url = new URL(raw);
  if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol === "https:") url.protocol = "wss:";
  if (url.protocol === "ws:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return;
  if (url.pathname === "/") url.pathname = "/v1/ws";
  if (url.pathname !== "/v1/ws") return;
  return url.toString();
}

function canonicalEndpoint(value: string | null): value is string {
  return typeof value === "string" && websocketUrl(value) === value;
}

// Links may suggest only an endpoint. Approval and credentials stay in the editor.
export function connectionSuggestion(query: string): string {
  const params = new URLSearchParams(query);
  const raw = params.get("server");
  if (params.size === 1 && canonicalEndpoint(raw)) return raw;
  throw new Error("連線連結無效。請手動執行 Scrapyard: Connect to Harness。");
}

/** A conversation link navigates the current connection and cannot change its server. */
export function parseConversationLink(query: string, endpoint: string): string {
  const params = new URLSearchParams(query);
  const server = params.get("server");
  const session = sessionParamsSchema.shape.sessionId.safeParse(params.get("session"));
  if (params.size === 2 && server === endpoint && canonicalEndpoint(server) && session.success)
    return session.data;
  throw new Error("對話連結無效或與目前的 Harness 伺服器不符。");
}

class UntrustedCertificate extends Error {}
async function selectCertificate(endpoint: string) {
  const selected = await vscode.window.showOpenDialog({
    title: "選擇管理員提供的 PEM 公開憑證",
    canSelectMany: false,
    canSelectFolders: false,
    filters: { 公開憑證: ["crt", "cer", "pem"] },
  });
  const file = selected?.[0];
  if (!file) return;
  const stat = await vscode.workspace.fs.stat(file);
  if (
    stat.type !== vscode.FileType.File ||
    stat.size > 16384 ||
    !/[.](crt|cer|pem)$/i.test(file.path)
  )
    throw new Error("請選擇單一 PEM 公開憑證。");
  const pem = Buffer.from(await vscode.workspace.fs.readFile(file))
    .toString("utf8")
    .trim();
  if (!/^-----BEGIN CERTIFICATE-----[a-zA-Z0-9+/=\s]+-----END CERTIFICATE-----$/.test(pem))
    throw new Error("只支援單一 PEM 公開憑證。");
  const cert = new X509Certificate(pem);
  const answer = await vscode.window.showWarningMessage(
    "請向管理員核對 SHA-256 指紋",
    {
      modal: true,
      detail:
        endpoint +
        "\n\n" +
        cert.fingerprint256 +
        "\n\n核對一致後才繼續。此憑證僅適用於上述伺服器。",
    },
    "指紋相符",
  );
  if (answer === "指紋相符") return cert.toString();
}

async function authorized(endpoint: string, token: string, ca?: string): Promise<boolean> {
  let untrusted = false;
  let denied = false;
  const client = new ScrapyardRpcClient(endpoint, (url) => {
    const socket = new WebSocket(url, {
      handshakeTimeout: 6000,
      ...(ca ? { ca } : {}),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    socket.once("error", (e) => {
      untrusted = [
        "DEPTH_ZERO_SELF_SIGNED_CERT",
        "SELF_SIGNED_CERT_IN_CHAIN",
        "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
        "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
      ].includes((e as NodeJS.ErrnoException).code ?? "");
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
    if (untrusted) throw new UntrustedCertificate("無法驗證伺服器憑證。");
    if (denied) return false;
    throw error;
  } finally {
    clearTimeout(timeout);
    client.close();
  }
}

export class HarnessConnection {
  constructor(private readonly secrets: vscode.SecretStorage) {}

  configuredEndpoint() {
    return websocketUrl(
      vscode.workspace.getConfiguration("scrapyard").get<string>("serverUrl", defaultUrl),
    );
  }

  endpoint() {
    const endpoint = this.configuredEndpoint();
    if (!endpoint) throw new Error(endpointHint);
    return endpoint;
  }

  async token(endpoint: string) {
    if (!canonicalEndpoint(endpoint)) return "";
    const saved = await this.secrets.get("scrapyard.serverToken:" + endpoint);
    if (saved !== undefined) return saved;
    if (endpoint !== this.configuredEndpoint()) return "";
    // Existing settings remain usable at the endpoint configured at the same scope.
    // A repository's serverUrl cannot redirect a user's legacy token to another server.
    const config = vscode.workspace.getConfiguration("scrapyard");
    const keys = config.inspect<string>("apiToken");
    const urls = config.inspect<string>("serverUrl");
    if (
      keys?.workspaceFolderValue !== undefined &&
      endpoint === websocketUrl(urls?.workspaceFolderValue)
    )
      return keys.workspaceFolderValue.trim();
    if (keys?.workspaceValue !== undefined && endpoint === websocketUrl(urls?.workspaceValue))
      return keys.workspaceValue.trim();
    if (endpoint === websocketUrl(urls?.globalValue ?? defaultUrl))
      return keys?.globalValue?.trim() ?? "";
    return "";
  }

  async certificate(endpoint: string) {
    return canonicalEndpoint(endpoint) && endpoint.startsWith("wss:")
      ? this.secrets.get("scrapyard.publicCertificate:" + endpoint)
      : undefined;
  }

  async configure(suggested?: string): Promise<boolean> {
    const config = vscode.workspace.getConfiguration("scrapyard");
    const current = this.configuredEndpoint();
    const value = await vscode.window.showInputBox({
      title: "連線至 Harness",
      prompt: suggested
        ? "請先向管理員確認網頁提供的網址，確認後按 Enter 連線。"
        : "貼上 Web「安裝與連線」中的 wss:// 連線網址。同機執行可使用預設值。",
      value: suggested ?? current ?? "",
      ignoreFocusOut: true,
      validateInput: (input) => (websocketUrl(input) ? undefined : endpointHint),
    });
    if (!value) return false;
    const endpoint = websocketUrl(value);
    if (!endpoint) throw new Error(endpointHint);
    let token = await this.token(endpoint);
    let ca = await this.certificate(endpoint);
    let ok: boolean;
    try {
      ok = await authorized(endpoint, token, ca);
    } catch (error) {
      if (!(error instanceof UntrustedCertificate) || !endpoint.startsWith("wss:")) throw error;
      const select = await vscode.window.showWarningMessage(
        "無法驗證 " + endpoint + " 的憑證。",
        { modal: true, detail: "自簽憑證可從配對頁下載。請先向管理員取得指紋。" },
        "選取公開憑證",
      );
      if (!select) return false;
      ca = await selectCertificate(endpoint);
      if (!ca) return false;
      ok = await authorized(endpoint, token, ca);
    }
    if (!ok) {
      const entered = await vscode.window.showInputBox({
        title: "Harness 存取權杖",
        prompt: "請輸入管理員提供給 " + endpoint + " 的權杖。VS Code 會記住這個連線。",
        password: true,
        ignoreFocusOut: true,
      });
      if (!entered?.trim()) return false;
      token = entered.trim();
      if (!(await authorized(endpoint, token, ca))) throw new Error("伺服器未接受這個權杖。");
    }
    if (ca) await this.secrets.store("scrapyard.publicCertificate:" + endpoint, ca);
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
