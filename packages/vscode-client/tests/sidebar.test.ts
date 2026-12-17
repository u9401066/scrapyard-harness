import { expect, it, vi } from "vitest";
import { createApp } from "../../server/src/http/app.js";
import { FakePlanningModel, fixtureWorkspace } from "../../server/tests/helpers.js";
import { defaultWebUrl, HarnessConnection } from "../src/connection.js";
import { SessionList } from "../src/session-list.js";

it("opens the local Web workspace on HTTP and preserves TLS for remote or secure endpoints", () => {
  expect(defaultWebUrl("ws://127.0.0.1:8080/v1/ws")).toBe("http://127.0.0.1:3080");
  expect(defaultWebUrl("ws://[::1]:8080")).toBe("http://[::1]:3080");
  expect(defaultWebUrl("wss://localhost/v1/ws")).toBe("https://localhost:3080");
  expect(defaultWebUrl("ws://harness.internal:8080")).toBe("https://harness.internal:3080");
});

const vscode = vi.hoisted(() => ({
  input: vi.fn(),
  get: vi.fn(),
  inspect: vi.fn(),
  update: vi.fn(),
}));
vi.mock("vscode", () => ({
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  workspace: {
    getConfiguration: () => ({ get: vscode.get, inspect: vscode.inspect, update: vscode.update }),
  },
  window: { showInputBox: vscode.input },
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
  expect(list.getChildren(item)).toEqual([]);
  list.dispose();
});

it("[sidebar.approvals] marks plan and tool decisions in the session list without switching conversations", () => {
  const list = new SessionList(
    async () => [],
    () => null,
  );
  const session = {
    id: "47d81b19-e107-48da-9531-78bb342ea388",
    title: "Temperature tests",
    repoId: "demo",
    workflowMode: "PLAN" as const,
    status: "RUNNING" as const,
  };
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

it("gives code captions and state indicators identical semantics across clients", async () => {
  const { codeCaption, workflowState } = await import("@scrapyard/client/presentation");
  expect(codeCaption("ts", "  x\r\ny\r\n")).toBe("ts · 2 行");
  expect(workflowState("blocked")).toEqual({ label: "受阻", tone: "attention" });
  expect(workflowState("new-status")).toEqual({ label: "new-status", tone: "neutral" });
});
