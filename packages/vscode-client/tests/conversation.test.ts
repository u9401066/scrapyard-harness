import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { ScrapyardRpcClient } from "@scrapyard/client";
import { conversationCatalogSchema } from "@scrapyard/protocol";
import { expect, it, vi } from "vitest";
import type { ExtensionContext, WebviewView } from "vscode";
import { improvementFixture } from "../../client/tests/improvement-fixture.js";
import { createApp } from "../../server/src/http/app.js";
import {
  createPlan,
  FakeAgentModel,
  FakePlanningModel,
  fixtureWorkspace,
} from "../../server/tests/helpers.js";
import type { ChatState, ChatView } from "../src/chat-view.js";
import { activate, deactivate } from "../src/extension.js";
import type { SessionList } from "../src/session-list.js";

const host = vi.hoisted(() => ({
  address: "",
  commands: new Map<string, (...args: unknown[]) => Promise<void>>(),
  registerView: vi.fn(),
  registerUri: vi.fn(),
  configChanged: vi.fn(),
  folders: [] as { uri: { fsPath: string; scheme: string } }[],
  tools: undefined as string[] | undefined,
  documents: [] as unknown[],
  diagnostics: vi.fn(() => [] as unknown[]),
  workspaceChanged: vi.fn(),
  providerChanged: vi.fn(),
  getExtension: vi.fn(),
  saved: vi.fn(),
  documentOpened: vi.fn(),
  documentClosed: vi.fn(),
  createPanel: vi.fn(),
  registerTree: vi.fn(),
  quickPick: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  input: vi.fn(),
  report: vi.fn(),
  showReport: vi.fn(),
  line: vi.fn(),
}));
vi.mock("vscode", () => {
  const disposable = () => ({ dispose() {} });
  return {
    env: { machineId: "fixture", sessionId: "fixture" },
    languages: { getDiagnostics: host.diagnostics, onDidChangeDiagnostics: disposable },
    extensions: {
      getExtension: host.getExtension,
      onDidChange: host.providerChanged.mockImplementation(disposable),
    },
    workspace: {
      workspaceFolders: host.folders,
      textDocuments: host.documents,
      onDidChangeWorkspaceFolders: (handler: () => void) => {
        host.workspaceChanged(handler);
        return disposable();
      },
      onDidOpenTextDocument: host.documentOpened.mockImplementation(disposable),
      onDidCloseTextDocument: host.documentClosed.mockImplementation(disposable),
      onDidChangeConfiguration: host.configChanged.mockImplementation(disposable),
      isTrusted: true,
      getConfiguration: () => ({
        get: (key: string, fallback: unknown) =>
          key === "serverUrl"
            ? host.address
            : key === "nodeTools"
              ? (host.tools ?? fallback)
              : fallback,
        inspect: () => undefined,
      }),
      registerTextDocumentContentProvider: disposable,
      onDidSaveTextDocument: host.saved.mockImplementation(disposable),
    },
    ViewColumn: { Beside: -2 },
    TreeItemCollapsibleState: { Collapsed: 1 },
    window: {
      onDidChangeActiveTextEditor: disposable,
      createWebviewPanel: host.createPanel,
      showQuickPick: host.quickPick,
      showInformationMessage: host.info,
      showWarningMessage: host.warning,
      registerUriHandler: host.registerUri.mockImplementation(disposable),
      showInputBox: host.input,
      createOutputChannel: () => ({
        ...disposable(),
        appendLine: host.line,
        replace: host.report,
        clear: vi.fn(),
        show: host.showReport,
      }),
      createStatusBarItem: () => ({ ...disposable(), show: vi.fn(), hide: vi.fn() }),
      registerTreeDataProvider: host.registerTree,
      registerWebviewViewProvider: host.registerView,
    },
    commands: {
      registerCommand: (id: string, fn: (...args: unknown[]) => Promise<void>) => {
        host.commands.set(id, fn);
        return disposable();
      },
      executeCommand: vi.fn(),
    },
    Uri: { joinPath: (...parts: string[]) => parts.join("/") },
    TreeItem: class {},
    ThemeIcon: class {},
    EventEmitter: class {
      fire() {}
      dispose() {}
    },
    StatusBarAlignment: { Left: 1 },
  };
});

it("restores the paused IDE indicator, updates it on Web commands and leaves an idle conversation alone during diagnostics", async () => {
  const fixture = await fixtureWorkspace(),
    app = createApp(fixture.settings, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { id } = await app.services.engine.createSession("demo");
    app.services.controls.pause(id);
    const store = app.services.store;
    const runId = store.getOrchestratorRunId(id);
    store.appendEvent(id, runId, "MODEL_RESPONSE_REJECTED", {
      kind: "unknown-tool",
      attempt: 1,
      limit: 3,
    });
    host.registerView.mockReturnValue({ dispose() {} });
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: async () => {} },
    } as unknown as ExtensionContext);
    const view = host.registerView.mock.calls[0]?.[1] as ChatView;
    const states: ChatState[] = [];
    const diagnosticMessages: unknown[] = [];
    let receive!: (msg: unknown) => Promise<void>;
    view.resolveWebviewView({
      webview: {
        onDidReceiveMessage: (fn: typeof receive) => {
          receive = fn;
        },
        asWebviewUri: (s: unknown) => s,
        postMessage: (data: ChatState & { type: string }) => {
          if (data.type === "state") states.push(data);
          if (data.type === "diagnostics") diagnosticMessages.push(data);
          return Promise.resolve(true);
        },
      },
      onDidDispose: vi.fn(),
    } as unknown as WebviewView);
    await host.commands.get("scrapyard.attachSession")?.(id);
    expect(states.at(-1)?.progress).toContain("已暫停");
    expect(states.at(-1)?.tone).toBe("attention");
    await app.inject({ method: "POST", url: `/v1/sessions/${id}/continue`, payload: {} });
    await vi.waitFor(() => expect(states.at(-1)?.progress).toContain("進行中"));
    await app.inject({ method: "POST", url: `/v1/sessions/${id}/pause`, payload: {} });
    await vi.waitFor(() => expect(states.at(-1)?.progress).toContain("已暫停"));
    const count = states.length;
    store.appendEvent(id, runId, "KERNEL_FAILURE", { kind: "step-limit", step: 16, limit: 16 });
    for (let i = 0; i < 20; i++)
      app.services.store.appendEvent(
        id,
        app.services.store.getOrchestratorRunId(id),
        "LEASE_RENEWED",
        {},
      );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(states).toHaveLength(count);
    expect(diagnosticMessages).toHaveLength(0);
    await receive({ type: "diagnostics", id, open: true });
    await vi.waitFor(() =>
      expect(diagnosticMessages.at(-1)).toMatchObject({
        id,
        events: expect.arrayContaining([
          expect.objectContaining({ eventType: "MODEL_RESPONSE_REJECTED" }),
          expect.objectContaining({ eventType: "KERNEL_FAILURE" }),
        ]),
      }),
    );
    expect(JSON.stringify(diagnosticMessages)).not.toMatch(/unknown-tool|step-limit/);
    expect(states).toHaveLength(count);
  } finally {
    for (const item of subscriptions) item?.dispose();
    deactivate();
    await app.close();
    await fixture.cleanup();
  }
});

it("[organize.ide] organizes rows without switching chats and refreshes the open title after Web edits", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp(fixture.settings, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  const states: ChatState[] = [];
  const saved = vi.fn();
  host.registerTree.mockClear();
  host.registerView.mockClear();
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { engine, store } = app.services;
    const { id } = await engine.createSession("demo");
    const pending = await engine.createSession("demo");
    await engine.submitPlan(pending.id, createPlan());
    store.appendEvent(id, store.getOrchestratorRunId(id), "SESSION_CHAT", {
      role: "user",
      content: "原本的問題",
    });
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: saved },
    } as unknown as ExtensionContext);
    const view = host.registerView.mock.calls[0]?.[1] as ChatView;
    view.resolveWebviewView({
      webview: {
        onDidReceiveMessage: vi.fn(),
        asWebviewUri: (s: string) => s,
        postMessage: async (msg: ChatState & { type: string }) => {
          if (msg.type === "state") states.push(msg);
          return true;
        },
      },
      onDidDispose: vi.fn(),
    } as unknown as WebviewView);
    const tree = host.registerTree.mock.calls[0]?.[1] as SessionList;
    const rows = async () => conversationCatalogSchema.parse(await tree.getChildren());
    const run = (command: string, ...args: unknown[]) =>
      host.commands.get(`scrapyard.${command}`)!(...args);
    await run("attachSession", id);
    const initial = states.at(-1)!;
    const current = (await rows()).find((s) => s.id === id)!;
    expect(tree.getTreeItem(current).contextValue).toBe("scrapyardSession");
    host.input.mockResolvedValueOnce(undefined);
    await run("renameSession", current);
    const validateInput = host.input.mock.calls.at(-1)?.[0].validateInput;
    expect(validateInput("")).toBeUndefined();
    expect(validateInput("a".repeat(121))).toBeTruthy();
    expect(validateInput("a\nb")).toBeTruthy();
    expect((await rows()).find((s) => s.id === id)?.title).toBe("原本的問題");
    host.input.mockResolvedValueOnce("  測試計畫  ");
    await run("renameSession", current);
    await vi.waitFor(() => expect(states.at(-1)?.title).toBe("測試計畫"));
    await run("archiveSession", current);
    expect((await rows()).map((s) => s.id)).toEqual([pending.id]);
    await run("archiveSession", (await rows())[0]);
    const [attention] = await rows();
    expect(attention).toMatchObject({ id: pending.id, archived: true });
    expect(tree.getTreeItem(attention!).description).toContain("等待核准 (1)");
    await run("showArchivedSessions");
    const archived = await rows();
    expect(archived).toHaveLength(2);
    const target = archived.find((s) => s.id === id)!;
    expect(tree.getTreeItem(target).contextValue).toBe("scrapyardArchivedSession");
    const web = await app.inject({
      method: "POST",
      url: `/v1/sessions/${id}/organize`,
      payload: { action: "rename", title: "由 Web 更名" },
    });
    expect(web.statusCode).toBe(200);
    await vi.waitFor(() => expect(states.at(-1)?.title).toBe("由 Web 更名"));
    expect((await rows()).find((s) => s.id === id)?.title).toBe("由 Web 更名");
    await run("restoreSession", target);
    expect((await rows()).map((s) => s.id)).toEqual([pending.id]);
    await run("showActiveSessions");
    host.input.mockResolvedValueOnce("");
    await run(
      "renameSession",
      (await rows()).find((s) => s.id === id),
    );
    await vi.waitFor(() => expect(states.at(-1)?.title).toBe("原本的問題"));
    expect(states.every((s) => s.id === id)).toBe(true);
    expect(states.at(-1)).toMatchObject({ progress: initial.progress, lines: initial.lines });
    expect(saved).toHaveBeenCalledTimes(1);
    expect(engine.getSession(id).status).toBe("RUNNING");
    expect(engine.getSession(pending.id).status).toBe("WAITING_APPROVAL");
  } finally {
    for (const item of subscriptions) item?.dispose();
    deactivate();
    await app.close();
    await fixture.cleanup();
  }
});

it("[side.return] routes a selection to an adjacent panel, restores its child row and rejects cross-session returns", async () => {
  const fixture = await fixtureWorkspace(),
    app = createApp(fixture.settings, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  function webview() {
    const messages: Record<string, unknown>[] = [];
    let receive: (data: unknown) => Promise<void>;
    return {
      messages,
      send: (data: unknown) => receive(data),
      onDidReceiveMessage: (fn: typeof receive) => {
        receive = fn;
      },
      asWebviewUri: (s: string) => s,
      postMessage: async (data: Record<string, unknown>) => {
        messages.push(data);
        return true;
      },
    };
  }
  const main = webview(),
    side = webview();
  let dispose = () => {};
  host.createPanel.mockReturnValue({
    webview: side,
    onDidDispose: (fn: () => void) => {
      dispose = fn;
    },
    dispose: () => dispose(),
  });
  host.registerTree.mockClear();
  host.registerView.mockClear();
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { id } = await app.services.engine.createSession("demo");
    const other = await app.services.engine.createSession("demo");
    const store = app.services.store;
    const { seq } = store.appendEvent(id, store.getOrchestratorRunId(id), "SESSION_CHAT", {
      role: "assistant",
      content: "Explain this step",
    });
    const modelCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init: RequestInit) => {
        const path = new URL(input).pathname;
        modelCalls.push(init.method + " " + path);
        if (path === "/v1/models") {
          expect(init.body).toBeUndefined();
          return Response.json({ data: [{ id: fixture.settings.modelName }] });
        }
        return Response.json({ choices: [{ message: { content: "Saved reply" } }] });
      }),
    );
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: async () => {} },
    } as unknown as ExtensionContext);
    const view = host.registerView.mock.calls[0]?.[1] as ChatView;
    view.resolveWebviewView({ webview: main, onDidDispose: vi.fn() } as unknown as WebviewView);
    await host.commands.get("scrapyard.attachSession")?.(id);
    await host.commands.get("scrapyard.askSideChat")?.("");
    expect(main.messages.at(-1)).toEqual({ type: "askSelection" });
    await main.send({ type: "side", id, sourceSeq: seq, excerpt: "other", question: "" });
    expect(host.createPanel).not.toHaveBeenCalled();
    await main.send({ type: "side", id, sourceSeq: seq, excerpt: "step", question: "Why?" });
    expect(host.createPanel).toHaveBeenCalledWith(
      "scrapyard.sideChat",
      expect.any(String),
      -2,
      expect.objectContaining({ localResourceRoots: ["ext/dist"] }),
    );
    await side.send({ type: "ready" });
    const sideId = side.messages.at(-1)?.id;
    expect(side.messages.at(-1)).toMatchObject({ type: "start", question: "Why?" });
    const messageId = randomUUID();
    await side.send({ type: "send", id: sideId, messageId, content: "Why?" });
    expect(modelCalls).toEqual(["GET /v1/models", "POST /v1/chat/completions"]);
    expect(side.messages.at(-1)).toMatchObject({ type: "sent", messageId });
    await side.send({ type: "bringBack", id: sideId, messageId, text: "forged" });
    expect(main.messages.at(-1)).toEqual({ type: "appendAnswer", id, text: "Saved reply" });
    const tree = host.registerTree.mock.calls[0]?.[1];
    const roots = await tree.getChildren();
    const parent = roots.find((r: { id: string }) => r.id === id);
    expect(tree.getTreeItem(parent).collapsibleState).toBe(1);
    const [child] = tree.getChildren(parent);
    const { command } = tree.getTreeItem(child);
    expect(command).toMatchObject({ command: "scrapyard.openSideChat", arguments: [id, sideId] });
    await host.commands.get("scrapyard.attachSession")?.(other.id);
    await side.send({ type: "bringBack", id: sideId, messageId });
    expect(side.messages.at(-1)).toMatchObject({ type: "error" });
    expect(main.messages.filter((m) => m.type === "appendAnswer")).toHaveLength(1);
    dispose();
    await host.commands.get(command.command)?.(...command.arguments);
    await side.send({ type: "ready" });
    expect(side.messages.at(-1)).toMatchObject({
      type: "state",
      id: sideId,
      lines: [{ content: "Why?" }, { content: "Saved reply" }],
    });
  } finally {
    vi.unstubAllGlobals();
    for (const item of subscriptions) item?.dispose();
    deactivate();
    await app.close();
    await fixture.cleanup();
  }
});

it("[harness2.ide] cancels the picker without execution and runs an approved task over WebSocket", async () => {
  const fixture = await fixtureWorkspace(),
    app = createApp(fixture.settings, new FakePlanningModel(), new FakeAgentModel());
  const subscriptions: { dispose(): void }[] = [];
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { engine, store } = app.services;
    const { id } = await engine.createSession("demo");
    await engine.submitPlan(id, createPlan());
    await engine.resolveApproval(id, true, store.currentPlanSeq(id));
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: async () => {} },
    } as unknown as ExtensionContext);
    await host.commands.get("scrapyard.attachSession")?.(id);
    const start = host.commands.get("scrapyard.harness2")!;
    host.quickPick.mockResolvedValueOnce(undefined);
    await start();
    expect(store.listEvents(id).some((e) => e.eventType === "HARNESS2_TRIAL")).toBe(false);
    host.quickPick.mockImplementationOnce((items: unknown[]) => items[0]);
    await start();
    const events = store.listEvents(id);
    expect(events.filter((e) => e.eventType === "HARNESS2_TRIAL")).toHaveLength(4);
    expect(events.find((e) => e.eventType === "HARNESS2_ADOPTED")?.payload).toMatchObject({
      mode: "sequential",
      k: 1,
    });
    expect(host.info).toHaveBeenCalledWith(expect.stringContaining("Harness² 完成 1"));
    host.quickPick.mockImplementationOnce((items: unknown[]) => {
      expect(items[0]).toMatchObject({
        description: expect.stringContaining("已驗證變更"),
        detail: expect.stringContaining("尚未提交"),
      });
      return undefined;
    });
    await host.commands.get("scrapyard.workflow")!();
    await host.commands.get("scrapyard.showRefinement")!();
    expect(host.line).toHaveBeenLastCalledWith(expect.stringContaining("已寫回隔離工作樹"));
    expect(host.line).toHaveBeenLastCalledWith(expect.stringContaining("沒有足夠證據"));
    expect(store.listEvents(id).filter((e) => e.eventType === "HARNESS2_TRIAL")).toHaveLength(4);
  } finally {
    for (const item of subscriptions) item?.dispose();
    deactivate();
    await app.close();
    await fixture.cleanup();
  }
}, 15000);

it("[hub.ide] opens the same pending conversation from the task center without approving it", async () => {
  const fixture = await fixtureWorkspace(),
    app = createApp(fixture.settings, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  const update = vi.fn();
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { engine } = app.services;
    const { id } = await engine.createSession("demo");
    await engine.submitPlan(id, createPlan("Shared task"));
    await engine.createSession();
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update },
    } as unknown as ExtensionContext);
    const open = host.commands.get("scrapyard.taskCenter")!;
    host.quickPick.mockResolvedValueOnce(undefined);
    await open();
    expect(update).not.toHaveBeenCalled();
    host.quickPick.mockImplementationOnce((items: unknown[]) => items[0]);
    await open();
    expect(host.quickPick.mock.calls.at(-1)?.[0]).toMatchObject([
      { label: "Shared task", sessionId: id, description: expect.stringContaining("等待核准") },
    ]);
    expect(update).toHaveBeenCalledWith("scrapyard.conversation", {
      id,
      endpoint: host.address.replace("http:", "ws:") + "/v1/ws",
      viewerOnly: false,
    });
    expect(engine.getSession(id).status).toBe("WAITING_APPROVAL");
  } finally {
    for (const item of subscriptions) item?.dispose();
    deactivate();
    await app.close();
    await fixture.cleanup();
  }
});

it("[plugins.ide] previews routed tools over WebSocket without creating a session or returning the objective", async () => {
  const f = await fixtureWorkspace(),
    app = createApp(f.settings, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: vi.fn() },
    } as unknown as ExtensionContext);
    const inspect = host.commands.get("scrapyard.inspectPlugins")!;
    host.input.mockResolvedValueOnce(undefined);
    await inspect();
    expect(host.report).not.toHaveBeenCalled();
    host.input.mockResolvedValueOnce("使用 MCP 查詢 fixture-only");
    await inspect();
    const text = host.report.mock.calls.at(-1)?.[0];
    expect(text).toContain("0 項契約問題");
    expect(text).toContain("scrapyard-toon");
    expect(text).not.toContain("fixture-only");
    const explorer = text.split("[explorer]")[1].split("[coder]")[0];
    expect(explorer).toContain("mcp.search_tools");
    expect(explorer).not.toContain("mcp.call");
    expect(app.services.engine.listSessions()).toHaveLength(0);
  } finally {
    for (const s of subscriptions) s?.dispose();
    deactivate();
    await app.close();
    await f.cleanup();
  }
});

it("[recipes.ide] reads a Web preset over the real socket and applies only after native confirmation to the attached session", async () => {
  const f = await fixtureWorkspace(),
    app = createApp(f.settings, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { id: sessionId } = await app.services.engine.createSession("demo");
    const post = async (payload: object) =>
      (
        await app.inject({
          method: "POST",
          url: "/v1/workspace/recipes",
          payload: { sessionId, ...payload },
        })
      ).json();
    const book = await post({ action: "list" });
    const spec = { ...book.current, disabled: ["scrapyard-code-search"], strategy: "brief" };
    await post({ action: "save", title: "審查版", revision: book.revision, spec });
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: vi.fn() },
    } as unknown as ExtensionContext);
    await host.commands.get("scrapyard.attachSession")?.(sessionId);
    const pick = host.commands.get("scrapyard.agentRecipes")!;
    const select = () =>
      host.quickPick.mockImplementationOnce(async (items) =>
        items.find((i: { label: string }) => i.label === "審查版"),
      );
    select();
    host.warning.mockResolvedValueOnce(undefined);
    await pick();
    expect((await post({ action: "list" })).current).toEqual(book.current);
    expect(host.warning.mock.calls.at(-1)?.[1].detail).toContain("停用 scrapyard-code-search");
    select();
    host.warning.mockResolvedValueOnce("套用配方");
    await pick();
    expect((await post({ action: "list" })).current).toEqual(spec);
  } finally {
    for (const s of subscriptions) s?.dispose();
    deactivate();
    await app.close();
    await f.cleanup();
  }
});

it("[workflow.ide] adds a future role note from the IDE over WebSocket and aborts when the attached session changes", async () => {
  const f = await fixtureWorkspace(),
    app = createApp(f.settings, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { engine } = app.services;
    const { id: sessionId } = await engine.createSession("demo");
    const other = await engine.createSession("demo");
    const taskId = randomUUID();
    await engine.submitPlan(sessionId, {
      objective: "Edit",
      summary: "Verify greeting",
      tasks: [{ id: taskId, title: "Check", verification: "Tests" }],
    });
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: vi.fn() },
    } as unknown as ExtensionContext);
    const attach = host.commands.get("scrapyard.attachSession")!;
    await attach(sessionId);
    const pick = host.commands.get("scrapyard.workflow")!;
    const select = () =>
      host.quickPick
        .mockImplementationOnce((items: unknown[]) => items[0])
        .mockImplementationOnce((items: { audience: string }[]) =>
          items.find((it) => it.audience === "verifier"),
        );
    select();
    host.input.mockResolvedValueOnce("  驗證圖表  ");
    await pick();
    const read = async () =>
      (
        await app.inject({
          method: "POST",
          url: "/v1/workspace/workflow",
          payload: { sessionId, action: "read" },
        })
      ).json().notes;
    expect(await read()).toMatchObject([
      { taskId, author: "VSCODE", text: "驗證圖表", audience: "verifier" },
    ]);
    select();
    host.input.mockImplementationOnce(async () => {
      await attach(other.id);
      return "stale";
    });
    await pick();
    expect(await read()).toHaveLength(1);
    expect(app.services.store.workflowInbox(other.id).notes).toHaveLength(0);
  } finally {
    for (const s of subscriptions) s?.dispose();
    deactivate();
    await app.close();
    await f.cleanup();
  }
});

it("[improvement.ide] opens a read-only worker report through Harness with no active conversation", async () => {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const f = await fixtureWorkspace();
  const root = join(f.root, "progress");
  await mkdir(join(root, "runs"), { recursive: true });
  const { status, receipts } = improvementFixture(Date.now());
  for (const row of receipts) {
    await writeFile(join(root, "runs", row.started + ".json"), JSON.stringify(row));
  }
  await writeFile(join(root, "runs", status.checked + ".json"), "{");
  const record = {
    ...status,
    state: "paused",
    total: 7,
    proposalCount: 2,
    controlRuns: 1,
    checked: Date.now(),
    directions: [],
    mission: "not-for-client",
  };
  await writeFile(join(root, "status.json"), JSON.stringify(record));
  const app = createApp({ ...f.settings, improvementDir: root }, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    let disconnect: () => void = () => {
      throw Error("no connected IDE socket");
    };
    app.server.once("upgrade", (_request, socket) => {
      disconnect = () => {
        socket.destroy();
      };
    });
    host.report.mockClear();
    host.showReport.mockClear();
    host.createPanel.mockReset();
    const reveal = vi.fn();
    const send = vi.fn().mockResolvedValue(true);
    let fromPanel!: (message: unknown) => void;
    let close!: () => void;
    const webview = {
      cspSource: "https://webview.test",
      html: "",
      asWebviewUri: (s: string) => s,
      postMessage: send,
      onDidReceiveMessage: (handler: typeof fromPanel) => {
        fromPanel = handler;
      },
    };
    host.createPanel.mockReturnValueOnce({
      webview,
      reveal,
      dispose: () => close(),
      onDidDispose: (handler: typeof close) => {
        close = handler;
      },
    });
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: async () => {} },
    } as unknown as ExtensionContext);
    await host.commands.get("scrapyard.improvement")?.();
    expect(host.createPanel).toHaveBeenCalledWith(
      "scrapyard.improvement",
      "自主改進",
      { viewColumn: -2, preserveFocus: true },
      expect.objectContaining({ localResourceRoots: ["ext/dist"] }),
    );
    expect(webview.html).toMatch(/default-src 'none'.*script-src 'nonce-/);
    expect(webview.html).not.toContain("private-material");
    fromPanel({ type: "ready" });
    expect(send.mock.calls.at(-1)?.[0].view.threads).toHaveLength(6);
    expect(host.showReport).not.toHaveBeenCalled();
    fromPanel({ type: "send", content: "read-only" });
    fromPanel({ type: "decision", approved: true });
    fromPanel({ type: "report" });
    expect(host.showReport).toHaveBeenCalledWith(true);
    await host.commands.get("scrapyard.improvement")?.();
    expect(host.createPanel).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledWith(undefined, true);
    expect(host.report).toHaveBeenCalledWith(expect.stringContaining("累計 7 輪"));
    const text = String(host.report.mock.calls.at(-1)?.[0]);
    expect(text).toContain("7 筆中有 1 筆損壞");
    expect(text).toContain("Glimmer · 已達單日上限 · 剩餘 0 次");
    expect(text).toContain("DS1214 · 待派工 · 剩餘 35 次");
    expect(text).toContain("需人工恢復派工。再評估時間未定");
    expect(text).toContain("最早再評估");
    expect(text).toContain("待人工審查 · Inkling");
    expect(text).toContain("下一步");
    expect(text).toContain("檢視修改差異");
    expect(text).toContain("行為測試未執行");
    expect(text).toContain("行為測試失敗");
    expect(text).toContain("行為測試通過 · 待人工審查 · 未整合");
    expect(text).toContain("審查拒絕 · 未整合 · 原因 · 修改範圍");
    expect(text).toContain("審查通過 · 已整合");
    expect(text.slice(text.indexOf("模型未標示"))).not.toContain("行為測試通過");
    expect(text).not.toContain("private-material");
    await writeFile(
      join(root, "status.json"),
      JSON.stringify({ ...record, total: 8, state: "running" }),
    );
    await vi.waitFor(
      () => expect(host.report).toHaveBeenCalledWith(expect.stringContaining("累計 8 輪")),
      { timeout: 8000 },
    );
    disconnect();
    await writeFile(
      join(root, "status.json"),
      JSON.stringify({ ...record, total: 9, state: "proposed" }),
    );
    await vi.waitFor(
      () => expect(host.report).toHaveBeenCalledWith(expect.stringContaining("累計 9 輪")),
      { timeout: 5000 },
    );
    expect(JSON.stringify(host.report.mock.calls)).not.toContain("not-for-client");
    expect(send).toHaveBeenCalledWith({ type: "progress", view: null });
    expect(send.mock.calls.at(-1)?.[0].view.summary).toContain("累計 9 輪");
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/not-for-client|private-material/);
    close();
    host.showReport.mockClear();
    fromPanel({ type: "report" });
    expect(host.showReport).not.toHaveBeenCalled();
    host.createPanel.mockImplementationOnce(() => {
      throw Error("synthetic missing webview");
    });
    await host.commands.get("scrapyard.improvement")?.();
    expect(host.showReport).toHaveBeenCalledWith(true);
    expect(app.services.store.listConversations()).toHaveLength(0);
  } finally {
    for (const item of subscriptions) item?.dispose();
    deactivate();
    await app.close();
    await f.cleanup();
  }
}, 21000);

it("[output.ide] follows the selected output receipt across attach, retry, failed response and chat switch", async () => {
  const f = await fixtureWorkspace();
  const app = createApp(f.settings, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  const states: ChatState[] = [];
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { store, engine } = app.services;
    const { id } = await engine.createSession("demo");
    const other = await engine.createSession();
    const run = store.getOrchestratorRunId(id);
    const plan = {
      phase: "act",
      basis: "phase",
      attempt: 1,
      inputSource: "estimate",
      inputTokens: 600,
      windowTokens: 8192,
      reserveTokens: 512,
      maxTokens: 4096,
      targetTokens: 1024,
      outputTokens: 1024,
      limitedBy: "target",
    };
    const cut = {
      kind: "output-limit",
      attempt: 1,
      limit: 2,
      outputTokens: 1024,
      nextOutputTokens: 2048,
    };
    store.appendEvent(id, run, "CONTEXT_USAGE_PLANNED", plan);
    store.appendEvent(id, run, "MODEL_RESPONSE_REJECTED", {
      ...cut,
      role: "coder",
      private: "fixture-private",
    });
    host.registerView.mockReturnValue({ dispose() {} });
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: async () => {} },
    } as unknown as ExtensionContext);
    const view = host.registerView.mock.calls.at(-1)?.[1] as ChatView;
    view.resolveWebviewView({
      webview: {
        onDidReceiveMessage: vi.fn(),
        asWebviewUri: (s: string) => s,
        postMessage: async (msg: ChatState & { type: string }) => {
          if (msg.type === "state") states.push(msg);
          return true;
        },
      },
      onDidDispose: vi.fn(),
    } as unknown as WebviewView);
    const attach = host.commands.get("scrapyard.attachSession")!;
    await attach(id);
    expect(states.at(-1)?.output).toMatchObject({
      cap: "單次輸出上限 1,024 tokens",
      status: "最近一次輸出截斷 · 可加量重試至 2,048 tokens",
    });
    store.appendEvent(id, run, "CONTEXT_USAGE_PLANNED", {
      ...plan,
      basis: "length",
      attempt: 2,
      outputTokens: 2048,
    });
    await vi.waitFor(() =>
      expect(states.at(-1)?.output?.status).toContain("已規劃加量重試至 2,048 tokens"),
    );
    store.appendEvent(id, run, "MODEL_RESPONSE_REJECTED", {
      ...cut,
      role: "coder",
      kind: "stream-incomplete",
      action: "stop",
      attempt: 2,
      outputTokens: 2048,
      nextOutputTokens: null,
    });
    store.appendEvent(id, run, "SESSION_CHAT", {
      role: "assistant",
      failed: true,
      content: "fixture-private",
    });
    await vi.waitFor(() =>
      expect(states.at(-1)?.lines.at(-1)).toMatchObject({
        failed: true,
        content: "回覆未完成，沒有可交付的答案。",
      }),
    );
    expect(states.at(-1)?.output?.status).toContain("最近一次串流中斷 · 已停止重試");
    expect(JSON.stringify(states)).not.toContain("fixture-private");
    await attach(other.id);
    expect(states.at(-1)?.output).toBeUndefined();
    expect(states.at(-1)?.lines).toHaveLength(0);
  } finally {
    for (const sub of subscriptions) sub?.dispose();
    deactivate();
    await app.close();
    await f.cleanup();
  }
});

it("[assembly.history.ide] opens a prior submission from the attached conversation over WebSocket without showing arguments or assuming acceptance", async () => {
  const f = await fixtureWorkspace(),
    app = createApp(f.settings, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { engine, store, pluginBus, agentDefinitions, integrations } = app.services;
    const { id: sessionId } = await engine.createSession("demo");
    const agentRunId = store.createAgentRun({ sessionId, role: "coder", modelId: "private-model" });
    const coder = agentDefinitions.get("coder");
    const active = integrations.scoped(pluginBus, {
      sessionId,
      agentRunId,
      role: "coder",
      groups: coder.toolGroups,
      toolNames: coder.toolNames,
    });
    active.recordSelection(active.descriptors());
    integrations.set(sessionId, "plugin", "scrapyard-code-search", false);
    active.recordRequests({
      type: "tool",
      call: {
        id: randomUUID(),
        name: "code_search.search",
        group: "search",
        arguments: { query: "private-data" },
      },
    });
    for (let i = 0; i < 12; i++) active.recordSelection(active.descriptors());
    store.finishAgentRun(agentRunId, { status: "completed", wallTimeMs: 1 });
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: vi.fn() },
    } as unknown as ExtensionContext);
    await host.commands.get("scrapyard.attachSession")?.(sessionId);
    const inspect = host.commands.get("scrapyard.assemblyHistory")!;
    host.quickPick.mockImplementationOnce(async (items) => items.at(0));
    await inspect();
    expect(host.report.mock.calls.at(-1)?.[0]).toContain("code_search.search · 本次執行已撤權");
    host.quickPick
      .mockImplementationOnce(async (items) =>
        items.find((item: { label: string }) => item.label === "更早的回合"),
      )
      .mockImplementationOnce(async (items) => items.at(0));
    await inspect();
    const text = host.report.mock.calls.at(-1)?.[0];
    expect(text).toContain("實作 · 第 1 步");
    expect(text).toContain("已完成 · 無驗收結論");
    expect(text).toContain("code_search.search · 已送模 · 回應前已撤權 · 請求 1 · 執行 0");
    expect(text).not.toMatch(/private-model|private-data|arguments|驗收通過/);
  } finally {
    for (const s of subscriptions) s?.dispose();
    deactivate();
    await app.close();
    await f.cleanup();
  }
});

it("[ide.agent.thread] follows a real delegated task over WebSocket and clears read-only agent navigation on session switch", async () => {
  const fixture = await fixtureWorkspace(),
    app = createApp(fixture.settings, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  const states: (ChatState & { showAgent?: string })[] = [];
  host.registerTree.mockClear();
  host.registerView.mockClear();
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { store, engine } = app.services;
    const { id } = await engine.createSession("demo");
    const other = await engine.createSession();
    const root = store.getOrchestratorRunId(id);
    const anchor = store.appendEvent(id, root, "SESSION_CHAT", {
      role: "user",
      content: "更新歡迎文字",
    });
    await engine.submitPlan(id, createPlan());
    await engine.resolveApproval(id, true, store.currentPlanSeq(id));
    const owner = store.createAgentRun({
      sessionId: id,
      role: "orchestrator",
      parentRunId: root,
      modelId: "private-model",
      leaseDurationMs: 60000,
    });
    const task = store.claimReadyTask(id, owner, 60000)!;
    const run = store.createAgentRun({
      sessionId: id,
      role: "coder",
      parentRunId: owner,
      modelId: "private-model",
      worktreePath: "private-tree",
    });
    const dispatch = store.appendEvent(id, run, "SUBAGENT_DISPATCHED", {
      role: "coder",
      taskId: task.id,
      attempt: 1,
      worktreePath: "private-tree",
    });
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: async () => {} },
    } as unknown as ExtensionContext);
    const attach = host.commands.get("scrapyard.attachSession")!;
    await attach(id);
    const tree = host.registerTree.mock.calls.find(([name]) => name === "scrapyard.taskRoute")![1];
    const step = tree.getChildren().find((item: { stepId?: string }) => item.stepId === task.id);
    const link = tree
      .getChildren(step)
      .find(
        (item: { command?: { arguments: { runId: string }[] } }) =>
          item.command?.arguments[0]?.runId === run,
      ).command;
    expect(link.command).toBe("scrapyard.openChat");
    const open = host.commands.get(link.command)!;
    await open(...link.arguments);
    let receive!: (msg: unknown) => Promise<void>;
    const view = host.registerView.mock.calls.at(-1)?.[1] as ChatView;
    view.resolveWebviewView({
      webview: {
        onDidReceiveMessage: (fn: typeof receive) => {
          receive = fn;
        },
        asWebviewUri: (s: string) => s,
        postMessage: async (msg: ChatState & { type: string }) => {
          if (msg.type === "state") states.push(msg);
          return true;
        },
      },
      onDidDispose: vi.fn(),
    } as unknown as WebviewView);
    await receive({ type: "ready" });
    const latest = () =>
      states
        .at(-1)
        ?.agentActivity?.flatMap((g) => g.runs)
        .find((row) => row.id === run);
    expect(states.at(-1)?.showAgent).toBe(run);
    expect(
      states.at(-1)?.agentActivity?.find((g) => g.runs.some((r) => r.id === run))?.anchor,
    ).toBe(anchor.seq);
    expect(latest()?.tone).toBe("active");
    expect(latest()?.events[0]?.seq).toBe(dispatch.seq);
    const started = store.appendEvent(id, run, "PLUGIN_TOOL_STARTED", {
      tool: "apply_patch",
      arguments: "private-input",
    });
    await vi.waitFor(() => expect(latest()?.events.at(-1)?.seq).toBe(started.seq));
    expect(states.at(-1)?.showAgent).toBeUndefined();
    store.finishAgentRun(run, { status: "completed", wallTimeMs: 800 });
    const finished = store.appendEvent(id, run, "SUBAGENT_RESULT", {
      role: "coder",
      taskId: task.id,
      ok: true,
      verification: "private-check",
    });
    await vi.waitFor(() => expect(latest()?.events.at(-1)?.seq).toBe(finished.seq));
    expect(latest()?.tone).toBe("success");
    expect(JSON.stringify(states)).not.toMatch(/private-(?:input|model|tree|check)/);
    await attach(other.id);
    await open(...link.arguments);
    expect(states.at(-1)).toMatchObject({ id: other.id, agentActivity: [] });
    expect(states.at(-1)?.showAgent).toBeUndefined();
    expect(states.filter((s) => s.showAgent)).toHaveLength(1);
  } finally {
    for (const sub of subscriptions) sub?.dispose();
    deactivate();
    await app.close();
    await fixture.cleanup();
  }
});

it("[sources.gitlab.ide] binds review links and decisions to the displayed platform and snapshot over the real socket", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp(
    { ...fixture.settings, projectGithub: true, projectGitlab: true },
    new FakePlanningModel(),
  );
  const subscriptions: { dispose(): void }[] = [];
  const project = app.services.projectSources;
  vi.spyOn(project.gitlab, "owner").mockResolvedValue("dev.user");
  vi.spyOn(project.github, "owner").mockResolvedValue("other");
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: async () => {} },
    } as unknown as ExtensionContext);
    const handler = host.registerUri.mock.calls.at(-1)?.[0];
    const review = (provider: string, code: string) =>
      handler.handleUri({ path: "/review-" + provider, query: "code=" + code });
    const source = async (payload: object) =>
      (await app.inject({ method: "POST", url: "/v1/workspace/projects/source", payload })).json();
    const grant = await source({ action: "connect", approved: true, provider: "gitlab" });
    const gh = await source({ action: "connect", approved: true });
    host.warning.mockClear();
    await expect(review("github", grant.code)).rejects.toThrow();
    await expect(review("gitlab", gh.code)).rejects.toThrow();
    await expect(review("gitlab", grant.code + "&provider=github")).rejects.toThrow();
    expect(host.warning).not.toHaveBeenCalled();
    host.warning.mockResolvedValueOnce("核准讀取");
    await review("gitlab", grant.code);
    expect(host.warning.mock.calls.at(-1)?.[0]).toContain("讀取 GitLab");
    expect(host.warning.mock.calls.at(-1)?.[1]).toMatchObject({
      modal: true,
      detail: expect.stringContaining("dev.user"),
    });
    const demo = await source({ action: "demo", approved: true, name: "experiment" });
    const preview = await source({
      action: "preview",
      provider: "gitlab",
      proof: grant.proof,
      repoId: demo.repoId,
      sha: demo.sha,
      name: "approved-snapshot",
      visibility: "public",
    });
    host.warning.mockResolvedValueOnce("拒絕");
    await review("gitlab", preview.code);
    const [title, options, approve] = host.warning.mock.calls.at(-1)!;
    expect(title).toContain("GitLab · 所有人可見");
    expect(options.detail).toContain(demo.sha);
    expect(options.detail).toContain("gitlab.com/dev.user/approved-snapshot");
    expect(approve).toBe("核准公開發布");
    await expect(review("gitlab", preview.code)).rejects.toThrow();
    host.quickPick.mockResolvedValueOnce("GitHub");
    host.input.mockResolvedValueOnce(gh.code);
    host.warning.mockResolvedValueOnce("拒絕");
    await host.commands.get("scrapyard.reviewGithubProject")?.();
    expect(host.warning.mock.calls.at(-1)?.[0]).toContain("讀取 GitHub");
    expect(host.warning.mock.calls.at(-1)?.[1].detail).toContain("other");
  } finally {
    for (const sub of subscriptions) sub?.dispose();
    deactivate();
    await app.close();
    await fixture.cleanup();
  }
});

it("[handoff.ide] confirms the same Harness conversation without binding a worktree or transferring approval", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp(fixture.settings, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  const update = vi.fn();
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { engine } = app.services;
    const { id, worktreePath } = await engine.createSession("demo");
    await engine.submitPlan(id, createPlan("handoff"));
    host.folders.push({ uri: { fsPath: worktreePath, scheme: "file" } });
    const endpoint = host.address.replace("http:", "ws:") + "/v1/ws";
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: {
        get: () => ({ endpoint: "wss://other.example/v1/ws", id, viewerOnly: false }),
        update,
      },
    } as unknown as ExtensionContext);
    const handler = host.registerUri.mock.calls.at(-1)?.[0];
    const open = (target = id, url = endpoint, fragment = "") =>
      handler.handleUri({
        path: "/conversation",
        query: new URLSearchParams({ server: url, session: target }).toString(),
        fragment,
      });
    host.info.mockClear();
    await expect(open(id, "wss://other.example/v1/ws")).rejects.toThrow();
    await expect(open(id, endpoint, "run")).rejects.toThrow();
    await expect(open(randomUUID())).rejects.toThrow();
    expect(host.info).not.toHaveBeenCalled();
    host.info.mockResolvedValueOnce(undefined);
    await open();
    expect(update).not.toHaveBeenCalled();
    host.info.mockResolvedValueOnce("接續對話");
    await open();
    expect(host.info.mock.calls.at(-1)?.[1]).toMatchObject({
      modal: true,
      detail: expect.stringContaining(endpoint),
    });
    expect(update).toHaveBeenCalledWith("scrapyard.conversation", {
      id,
      endpoint,
      viewerOnly: true,
    });
    expect(engine.getSession(id).status).toBe("WAITING_APPROVAL");
    const count = async () =>
      (await app.inject({ method: "GET", url: "/v1/sessions/" + id + "/nodes" })).json().length;
    expect(await count()).toBe(0);
    await host.commands.get("scrapyard.attachSession")!(id);
    expect(await count()).toBe(1);
    host.address = "https://other.example";
    host.configChanged.mock.calls.at(-1)?.[0]({ affectsConfiguration: () => true });
    await vi.waitFor(async () => expect(await count()).toBe(0));
    expect(engine.getSession(id).status).toBe("WAITING_APPROVAL");
  } finally {
    host.folders.length = 0;
    for (const item of subscriptions) item?.dispose();
    deactivate();
    await app.close();
    await fixture.cleanup();
  }
});

it("[nodes.ide] advertises only the trusted worktree profile, narrows tools and drops stale callbacks over WebSocket", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp(fixture.settings, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  const rpc = vi.spyOn(ScrapyardRpcClient.prototype, "call");
  const calls = (method: string) =>
    rpc.mock.calls.filter(([name]) => name === method).map(([, params]) => params);
  const config = () =>
    host.configChanged.mock.calls.at(-1)?.[0]({
      affectsConfiguration: (key: string) => key === "scrapyard.nodeTools",
    });
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { id, worktreePath } = await app.services.engine.createSession("demo");
    const uri = (name: string) => ({
      scheme: "file",
      path: path.resolve(worktreePath, name),
      fsPath: path.resolve(worktreePath, name),
    });
    const ts = uri("app.ts");
    const py = uri("main.py");
    const js = uri("index.js");
    const yaml = uri("settings.yaml");
    for (const file of [ts, py, js, yaml]) await writeFile(file.fsPath, "fixture");
    host.folders.push({ uri: uri(".") });
    host.tools = ["diagnostics", "navigation", "patch"];
    host.documents.push({ uri: ts, languageId: "typescript" }, { uri: py, languageId: "python" });
    host.getExtension.mockImplementation((name: string) => ({
      isActive: name === "vscode.typescript-language-features",
    }));
    host.diagnostics.mockReturnValue([
      [yaml, [{ message: "fixture" }]],
      [uri("../another.rs"), [{}]],
      [uri(".env.py"), [{}]],
      [uri("unknown.txt"), [{}]],
    ]);
    const before = host.workspaceChanged.mock.calls.length;
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: vi.fn() },
    } as unknown as ExtensionContext);
    const attach = () => host.commands.get("scrapyard.attachSession")!(id);
    await attach();
    expect(calls("node.register")).toEqual([
      {
        nodeId: expect.any(String),
        sessionId: id,
        worktreePath,
        profile: { tools: host.tools, languages: ["typescript", "yaml"] },
      },
    ]);
    const opened = host.documentOpened.mock.calls.at(-1)?.[0];
    const saved = host.saved.mock.calls.at(-1)?.[0];
    const providers = host.providerChanged.mock.calls.at(-1)?.[0];
    host.documents.push({ uri: js, languageId: "javascript" });
    opened();
    opened();
    await vi.waitFor(() =>
      expect(calls("node.profile")).toEqual([
        {
          sessionId: id,
          profile: { tools: host.tools, languages: ["javascript", "typescript", "yaml"] },
        },
      ]),
    );
    saved({ uri: ts });
    saved({ uri: uri("../another.rs") });
    await vi.waitFor(() =>
      expect(calls("node.activity")).toEqual([{ sessionId: id, kind: "file_saved" }]),
    );
    host.getExtension.mockImplementation((name: string) => ({
      isActive: name === "ms-python.vscode-pylance",
    }));
    providers();
    await vi.waitFor(() =>
      expect(calls("node.profile").at(-1)).toEqual({
        sessionId: id,
        profile: { tools: host.tools, languages: ["python", "yaml"] },
      }),
    );
    host.tools = ["diagnostics"];
    config();
    await vi.waitFor(() =>
      expect(calls("node.register").at(-1)?.profile).toEqual({
        tools: ["diagnostics"],
        languages: ["python", "yaml"],
      }),
    );
    await vi.waitFor(() => expect(calls("session.attach")).toHaveLength(2));
    host.tools = ["diagnostics", "patch"];
    config();
    expect(calls("node.register")).toHaveLength(2);
    await expect(host.commands.get("scrapyard.syncToWorkspace")!()).rejects.toThrow("patch");
    expect(calls("session.sync_to_node")).toHaveLength(0);
    await attach();
    expect(calls("node.register").at(-1)?.profile).toMatchObject({ tools: host.tools });
    host.tools = [];
    config();
    await vi.waitFor(() => expect(calls("session.attach").at(-1)?.role).toBe("viewer"));
    host.tools = ["diagnostics"];
    config();
    expect(calls("node.register")).toHaveLength(3);
    await attach();
    const currentSave = host.saved.mock.calls.at(-1)?.[0];
    const documentClosed = host.documentClosed.mock.calls.at(-1)?.[0];
    host.documents.length = 0;
    documentClosed();
    host.folders[0] = { uri: uri("../next") };
    for (const [changed] of host.workspaceChanged.mock.calls.slice(before)) changed();
    await vi.waitFor(() => expect(calls("session.attach").at(-1)?.role).toBe("viewer"));
    currentSave({ uri: ts });
    saved({ uri: ts });
    providers();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(calls("node.register")).toHaveLength(4);
    expect(calls("node.profile")).toHaveLength(2);
    expect(calls("node.activity")).toHaveLength(1);
    host.folders[0] = { uri: uri(".") };
    app.services.store.organizeConversation(id, { action: "archive" }, "WEB");
    await attach();
    expect(calls("node.register")).toHaveLength(4);
    expect(calls("session.attach").at(-1)?.role).toBe("viewer");
  } finally {
    rpc.mockRestore();
    host.tools = undefined;
    host.folders.length = 0;
    host.documents.length = 0;
    host.getExtension.mockReset();
    host.diagnostics.mockReturnValue([]);
    for (const subscription of subscriptions) subscription?.dispose();
    deactivate();
    await app.close();
    await fixture.cleanup();
  }
});

it("[fleet.reconnect] cancels stale reconnects after explicit reattachment and preserves the reduced tool set", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp(fixture.settings, new FakePlanningModel());
  const subscriptions: { dispose(): void }[] = [];
  const rpc = vi.spyOn(ScrapyardRpcClient.prototype, "call");
  const registrations = () =>
    rpc.mock.calls.filter(([method]) => method === "node.register").map(([, params]) => params);
  try {
    host.address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { id, worktreePath } = await app.services.engine.createSession("demo");
    host.folders.push({ uri: { scheme: "file", fsPath: worktreePath } });
    host.tools = ["diagnostics", "patch"];
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: vi.fn() },
    } as unknown as ExtensionContext);
    const attach = () => host.commands.get("scrapyard.attachSession")!(id);
    await attach();
    // A session without an approved plan must never sync, including on reconnect.
    await expect(host.commands.get("scrapyard.syncToWorkspace")!()).rejects.toThrow();
    const count = async () =>
      (await app.inject({ method: "GET", url: "/v1/sessions/" + id + "/nodes" })).json().length;
    const disconnect = async () => {
      const last = rpc.mock.calls.findLastIndex(([method]) => method === "session.attach");
      const connection = rpc.mock.contexts[last] as ScrapyardRpcClient;
      connection.close();
      await vi.waitFor(async () => expect(await count()).toBe(0));
      await new Promise((resolve) => setTimeout(resolve, 40));
    };
    await disconnect();
    await attach();
    await new Promise((resolve) => setTimeout(resolve, 1800));
    expect(registrations()).toHaveLength(2);
    await disconnect();
    host.tools = ["diagnostics"];
    host.configChanged.mock.calls.at(-1)?.[0]({
      affectsConfiguration: (key: string) => key === "scrapyard.nodeTools",
    });
    await vi.waitFor(async () => expect(await count()).toBe(1), { timeout: 3000 });
    expect(registrations().at(-1)?.profile).toMatchObject({ tools: ["diagnostics"] });
    await disconnect();
    host.tools = ["diagnostics", "patch"];
    host.configChanged.mock.calls.at(-1)?.[0]({
      affectsConfiguration: (key: string) => key === "scrapyard.nodeTools",
    });
    await vi.waitFor(async () => expect(await count()).toBe(1), { timeout: 4000 });
    expect(registrations()).toHaveLength(4);
    expect(registrations().at(-1)?.profile).toMatchObject({ tools: ["diagnostics"] });
    await expect(host.commands.get("scrapyard.syncToWorkspace")!()).rejects.toThrow("patch");
    expect(rpc.mock.calls.filter(([method]) => method === "session.sync_to_node")).toHaveLength(1);
  } finally {
    rpc.mockRestore();
    host.tools = undefined;
    host.folders.length = 0;
    for (const subscription of subscriptions) subscription?.dispose();
    deactivate();
    await app.close();
    await fixture.cleanup();
  }
});
