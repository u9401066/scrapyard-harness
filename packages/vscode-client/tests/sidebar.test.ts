import { execFileSync } from "node:child_process";
import type { IncomingMessage } from "node:http";
import { createServer } from "node:https";
import { expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { createApp } from "../../server/src/http/app.js";
import { FakePlanningModel, fixtureWorkspace } from "../../server/tests/helpers.js";
import {
  connectionSuggestion,
  defaultWebUrl,
  HarnessConnection,
  workspaceLink,
  workspaceOrigin,
} from "../src/connection.js";
import { SessionList } from "../src/session-list.js";

it("opens the local Web workspace on HTTP and preserves TLS for remote or secure endpoints", () => {
  expect(defaultWebUrl("ws://127.0.0.1:8080/v1/ws")).toBe("http://127.0.0.1:3080");
  expect(defaultWebUrl("ws://[::1]:8080")).toBe("http://[::1]:3080");
  expect(defaultWebUrl("wss://localhost/v1/ws")).toBe("https://localhost:3080");
  expect(defaultWebUrl("ws://harness.internal:8080")).toBe("https://harness.internal:3080");
});

it("[connect.ide] follows a shared WSS origin when an internal server advertises its LAN address", () => {
  const lan = "https://inside.example:3080/workspaces";
  expect(workspaceOrigin("wss://edge.example:3080/v1/ws", lan)).toBe("https://edge.example:3080");
  expect(workspaceOrigin("wss://edge.example/v1/ws", lan)).toBe("https://edge.example");
  expect(workspaceOrigin("ws://inside.example:8080/v1/ws", lan)).toBe(lan);
  expect(workspaceOrigin("wss://inside.example:8080/v1/ws", lan)).toBe(lan);
  expect(workspaceOrigin("wss://edge.example:3080/v1/ws", lan, "https://web.example")).toBe(
    "https://web.example",
  );
});

it("[orca.ide] opens the active renderer without carrying server-specific paths or query secrets", () => {
  const origin = "https://edge.example:3080/workspaces?ignored=1";
  expect(workspaceLink(origin, "sample", "workflow")).toBe(
    "https://edge.example:3080/?session=sample&view=workflow",
  );
  expect(workspaceLink(origin, "sample", "recipes")).toBe(
    "https://edge.example:3080/?session=sample&view=settings&section=recipes",
  );
  expect(workspaceLink(origin, "sample", "promote")).toBe(
    "https://edge.example:3080/?session=sample&view=promote",
  );
  expect(() => workspaceLink("https://user@example.test", "sample")).toThrow();
  expect(() => workspaceLink("file:///workspaces", "sample")).toThrow();
});

const vscode = vi.hoisted(() => ({
  input: vi.fn(),
  warn: vi.fn(),
  open: vi.fn(),
  read: vi.fn(),
  get: vi.fn(),
  inspect: vi.fn(),
  update: vi.fn(),
}));
vi.mock("vscode", () => ({
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  FileType: { File: 1 },
  workspace: {
    fs: { stat: async () => ({ size: 1024, type: 1 }), readFile: vscode.read },
    getConfiguration: () => ({ get: vscode.get, inspect: vscode.inspect, update: vscode.update }),
  },
  window: {
    showInputBox: vscode.input,
    showWarningMessage: vscode.warn,
    showOpenDialog: vscode.open,
  },
  TreeItem: class {
    constructor(readonly label: string) {}
  },
  ThemeIcon: class {
    constructor(readonly id: string) {}
  },
  EventEmitter: class {
    event = () => undefined;
    fire() {}
    dispose() {}
  },
}));

it("[sidebar.sessions] native conversation rows open the existing server ID", async () => {
  const item = {
    id: "47d81b19-e107-48da-9531-78bb342ea388",
    title: "Temperature tests",
    status: "RUNNING" as const,
    repoId: "demo",
    workflowMode: "PLAN" as const,
  };
  const list = new SessionList(
    async () => [item],
    () => item.id,
  );
  expect(await list.getChildren()).toEqual([item]);
  expect(list.getTreeItem(item)).toMatchObject({
    label: item.title,
    id: item.id,
    command: { command: "scrapyard.attachSession", arguments: [item.id] },
  });
  const planning = { ...item, title: "/plan 修正登入\n驗收條件" };
  expect(list.getTreeItem(planning)).toMatchObject({
    label: "修正登入",
    id: item.id,
    tooltip: expect.stringContaining(planning.title),
  });
  expect(list.getChildren(item)).toEqual([]);
  list.dispose();
});

it("[sidebar.approvals] marks plan and tool decisions in the session list without switching conversations", async () => {
  const session = {
    id: "47d81b19-e107-48da-9531-78bb342ea388",
    title: "Temperature tests",
    repoId: "demo",
    workflowMode: "PLAN" as const,
    status: "RUNNING" as const,
  };
  const archived = { ...session, archived: true, pendingToolApprovals: 2 };
  const list = new SessionList(
    async () => [archived],
    () => null,
  );
  expect(await list.getChildren()).toEqual([archived]);
  expect(list.getTreeItem(archived)).toMatchObject({
    description: "demo · 等待核准 (2) · 已封存",
    iconPath: { id: "bell" },
  });
  expect(list.getTreeItem({ ...session, status: "WAITING_APPROVAL" })).toMatchObject({
    description: "demo · 等待核准 (1)",
    iconPath: { id: "bell" },
  });
  expect(list.getTreeItem({ ...session, pendingToolApprovals: 2 })).toMatchObject({
    description: "demo · 等待核准 (2)",
    command: { command: "scrapyard.attachSession", arguments: [session.id] },
  });
  expect(list.getTreeItem(session)).toMatchObject({
    description: "demo · 進行中",
    iconPath: { id: "comment" },
  });
  list.dispose();
});

it("asks for a server key once, remembers it for that endpoint and keeps it off other servers", async () => {
  vi.clearAllMocks();
  const fixture = await fixtureWorkspace();
  const app = createApp({ ...fixture.settings, apiToken: "test-ide-key" }, new FakePlanningModel());
  const saved = new Map<string, string>();
  const secrets = {
    get: async (k: string) => saved.get(k),
    store: async (k: string, v: string) => {
      saved.set(k, v);
    },
    delete: async (k: string) => {
      saved.delete(k);
    },
    onDidChange: vi.fn(),
    keys: async () => [...saved.keys()],
  };
  let configured = "ws://127.0.0.1:8080/v1/ws";
  vscode.get.mockImplementation(() => configured);
  vscode.inspect.mockImplementation((key: string) =>
    key === "serverUrl" ? { globalValue: configured } : {},
  );
  vscode.update.mockImplementation(async (_key: string, value: string) => {
    configured = value;
  });
  try {
    const server = await app.listen({ host: "127.0.0.1", port: 0 });
    vscode.input.mockResolvedValueOnce(server).mockResolvedValueOnce("test-ide-key");
    const connection = new HarnessConnection(secrets);
    expect(await connection.configure()).toBe(true);
    expect(vscode.input).toHaveBeenCalledTimes(2);
    expect(vscode.update).toHaveBeenCalledTimes(1);
    const reopened = new HarnessConnection(secrets);
    expect(await reopened.token(reopened.endpoint())).toBe("test-ide-key");
    expect(await reopened.token("ws://other.example/v1/ws")).toBe("");
    vscode.input.mockResolvedValueOnce(server);
    expect(await reopened.configure()).toBe(true);
    expect(vscode.input).toHaveBeenCalledTimes(3);
  } finally {
    await app.close();
    await fixture.cleanup();
  }
});

it("preserves code, indentation, embedded fences and HTML as literal text in the IDE", async () => {
  const { splitMessage } = await import("../src/chat-content.js");
  expect(splitMessage("Example\n````ts\n  const tag = '<b>'\n```\n````\nDone")).toEqual([
    { kind: "text", text: "Example\n" },
    { kind: "code", language: "ts", text: "  const tag = '<b>'\n```\n" },
    { kind: "text", text: "\nDone" },
  ]);
  expect(splitMessage("~~~\r\n  partial")).toEqual([
    { kind: "code", language: "程式碼", text: "  partial" },
  ]);
});

it("[client.caption] distinguishes empty code from blank lines in the shared Web and IDE caption", async () => {
  const { codeCaption } = await import("@scrapyard/client/presentation");
  for (const [body, lines] of [
    ["", 0],
    [" ", 1],
    ["\n", 1],
    ["\r\n", 1],
    ["\r", 1],
    ["\r\r", 2],
    ["甲\r乙\r", 2],
    ["甲\r\n乙\r丙\n丁", 4],
    ["\n\n", 2],
    ["\tcode", 1],
    ["甲\n乙\n", 2],
    ["\t甲\r\n乙\r\n", 2],
  ] as const)
    expect(codeCaption("", body)).toBe(`程式碼 · ${lines} 行`);
  expect(codeCaption("ts", "")).toBe("ts · 0 行");
});

it("gives code captions and state indicators identical semantics across clients", async () => {
  const { codeCaption, workflowState } = await import("@scrapyard/client/presentation");
  expect(codeCaption("ts", "  x\r\ny\r\n")).toBe("ts · 2 行");
  expect(workflowState("blocked")).toEqual({ label: "受阻", tone: "attention" });
  expect(workflowState("new-status")).toEqual({ label: "new-status", tone: "neutral" });
});

it("[connect.link] accepts one credential-free WSS endpoint or local WS and rejects redirects and injected options", async () => {
  for (const url of ["wss://edge.example:3080/v1/ws", "ws://127.0.0.1:8080/v1/ws"]) {
    expect(connectionSuggestion("server=" + encodeURIComponent(url))).toBe(url);
  }
  for (const query of [
    "server=ws://edge.example/v1/ws",
    "server=wss://user@edge.example/v1/ws",
    "server=wss://edge.example/foo",
    "server=wss://edge.example/v1/ws?key=abc",
    "server=wss://edge.example/v1/ws&code=0000000000",
    "server=wss://a/v1/ws&server=wss://b/v1/ws",
  ]) {
    expect(() => connectionSuggestion(query)).toThrow();
  }
  const get = vi.fn(),
    store = vi.fn();
  vscode.get.mockReturnValue("ws://127.0.0.1:8080/v1/ws");
  vscode.input.mockResolvedValueOnce(undefined);
  const url = "wss://edge.example/v1/ws";
  expect(
    await new HarnessConnection({
      get,
      store,
      delete: vi.fn(),
      onDidChange: vi.fn(),
      keys: vi.fn(),
    }).configure(url),
  ).toBe(false);
  expect(vscode.input).toHaveBeenLastCalledWith(expect.objectContaining({ value: url }));
  expect(get).not.toHaveBeenCalled();
  expect(store).not.toHaveBeenCalled();
});

it("[connect.tls] requires fingerprint confirmation before authorizing a self-signed endpoint and scopes trust to that address", async () => {
  // Generate a short-lived, in-memory fixture. No host certificates or keys are loaded.
  const pem = execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-days",
      "1",
      "-keyout",
      "-",
      "-out",
      "-",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const cert = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/)?.[0];
  if (!cert) throw new Error("Fixture certificate missing");
  const server = createServer({ key: pem, cert });
  const sockets = new WebSocketServer({
    server,
    verifyClient: ({ req }: { req: IncomingMessage }) =>
      req.headers.authorization === "Bearer fixture-only",
  });
  sockets.on("connection", (s) =>
    s.on("message", (msg) =>
      s.send(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(msg.toString()).id, result: [] })),
    ),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test port");
    const endpoint = "wss://127.0.0.1:" + address.port + "/v1/ws";
    const saved = new Map<string, string>();
    const storage = {
      get: async (key: string) => saved.get(key),
      store: async (key: string, val: string) => {
        saved.set(key, val);
      },
      delete: vi.fn(),
      onDidChange: vi.fn(),
      keys: vi.fn(),
    };
    const client = new HarnessConnection(storage);
    vscode.get.mockReturnValue(endpoint);
    vscode.inspect.mockReturnValue({});
    vscode.open.mockResolvedValue([{ path: "/test.crt" }]);
    vscode.read.mockResolvedValue(Buffer.from(cert));
    vscode.warn.mockResolvedValueOnce("選取公開憑證").mockResolvedValueOnce(undefined);
    vscode.input.mockResolvedValueOnce(endpoint);
    expect(await client.configure(endpoint)).toBe(false);
    expect(saved.size).toBe(0);
    vscode.warn.mockResolvedValueOnce("選取公開憑證").mockResolvedValueOnce("指紋相符");
    vscode.input.mockResolvedValueOnce(endpoint).mockResolvedValueOnce("fixture-only");
    expect(await client.configure(endpoint)).toBe(true);
    expect(await client.certificate(endpoint)).toContain(cert);
    expect(await client.certificate("wss://other.example/v1/ws")).toBeUndefined();
    vscode.input.mockResolvedValueOnce(endpoint);
    expect(await new HarnessConnection(storage).configure()).toBe(true);
  } finally {
    sockets.close();
    server.close();
  }
});

it("[client.caption.replay] counts the same 19 newline fixtures with and without a language", async () => {
  const { codeCaption } = await import("@scrapyard/client/presentation");
  for (const [body, lines] of [
    ["", 0],
    ["one", 1],
    ["\r", 1],
    ["\n", 1],
    ["\r\n", 1],
    ["\r\n\r\n", 2],
    ["a\r\nb", 2],
    ["a\r\nb\r\n", 2],
    ["a\rb\rc", 3],
    ["a\n\nb", 3],
    ["\r\n \n", 2],
    ["  ", 1],
    ["\t", 1],
    ["\r\r\n", 2],
    ["測試\n🌿\r\n", 2],
    ["a\n\rb", 3],
    ["\r\n\n\r", 3],
    ["x".repeat(16384) + "\r\n", 1],
    ["\n".repeat(300), 300],
  ] as const) {
    for (const language of ["", "ts"])
      expect(codeCaption(language, body)).toBe((language || "程式碼") + " · " + lines + " 行");
  }
});
