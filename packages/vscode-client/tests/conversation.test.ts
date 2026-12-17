import { expect, it, vi } from "vitest";
import type { ExtensionContext, WebviewView } from "vscode";
import { createApp } from "../../server/src/http/app.js";
import { FakePlanningModel, fixtureWorkspace } from "../../server/tests/helpers.js";
import type { ChatState, ChatView } from "../src/chat-view.js";
import { activate, deactivate } from "../src/extension.js";

const host = vi.hoisted(() => ({
  address: "",
  commands: new Map<string, (id: string) => Promise<void>>(),
  registerView: vi.fn(),
}));
vi.mock("vscode", () => {
  const disposable = () => ({ dispose() {} });
  return {
    env: { machineId: "fixture", sessionId: "fixture" },
    workspace: {
      workspaceFolders: [],
      isTrusted: true,
      getConfiguration: () => ({
        get: (key: string, fallback: unknown) => (key === "serverUrl" ? host.address : fallback),
        inspect: () => undefined,
      }),
      registerTextDocumentContentProvider: disposable,
      onDidSaveTextDocument: disposable,
    },
    window: {
      registerUriHandler: disposable,
      createOutputChannel: () => ({ ...disposable(), appendLine: vi.fn() }),
      createStatusBarItem: () => ({ ...disposable(), show: vi.fn() }),
      registerTreeDataProvider: disposable,
      registerWebviewViewProvider: host.registerView,
    },
    commands: {
      registerCommand: (id: string, fn: (id: string) => Promise<void>) => {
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
    host.registerView.mockReturnValue({ dispose() {} });
    activate({
      extensionUri: "ext",
      subscriptions,
      secrets: { get: async () => undefined },
      workspaceState: { get: () => undefined, update: async () => {} },
    } as unknown as ExtensionContext);
    const view = host.registerView.mock.calls[0]?.[1] as ChatView;
    const states: ChatState[] = [];
    view.resolveWebviewView({
      webview: {
        onDidReceiveMessage: vi.fn(),
        asWebviewUri: (s: unknown) => s,
        postMessage: (data: ChatState & { type: string }) => {
          if (data.type === "state") states.push(data);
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
    for (let i = 0; i < 20; i++)
      app.services.store.appendEvent(
        id,
        app.services.store.getOrchestratorRunId(id),
        "LEASE_RENEWED",
        {},
      );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(states).toHaveLength(count);
  } finally {
    for (const item of subscriptions) item?.dispose();
    deactivate();
    await app.close();
    await fixture.cleanup();
  }
});
