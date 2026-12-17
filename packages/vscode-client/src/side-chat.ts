import type { ScrapyardRpcClient } from "@scrapyard/client";
import { type SideChat, sideChatRequestSchema, sideChatSchema } from "@scrapyard/protocol";
import * as vscode from "vscode";
import { type ChatState, chatHtml } from "./chat-view.js";

function panelState(thread: SideChat, parent: string): ChatState {
  return {
    id: thread.sideId,
    title: "側邊對話 · " + parent,
    side: { sourceSeq: thread.sourceSeq, excerpt: thread.excerpt },
    progress: "唯讀 · 參考主對話至 #" + thread.sourceSeq,
    project: "",
    tone: "neutral",
    lines: thread.turns.flatMap(({ question, answer, messageId }, i) => [
      { seq: 2 * i + 1, author: "你", content: question },
      { seq: 2 * i + 2, author: "Scrapyard", assistant: true, messageId, content: answer },
    ]),
    approvals: [],
    planPending: false,
  };
}

export class SideChatPanels {
  private readonly panels = new Map<
    string,
    { panel: vscode.WebviewPanel; refresh: (thread: SideChat) => void }
  >();
  constructor(
    private readonly uri: vscode.Uri,
    private readonly client: (parent: string) => ScrapyardRpcClient,
    private readonly append: (parent: string, answer: string) => Promise<void>,
  ) {}

  dispose() {
    for (const { panel } of this.panels.values()) panel.dispose();
    this.panels.clear();
  }

  open(parent: string, thread: SideChat, initial = "") {
    const { sessionId, sideId } = thread;
    const key = sessionId + "/" + sideId;
    const previous = this.panels.get(key);
    if (previous) {
      previous.refresh(thread);
      previous.panel.reveal();
      return;
    }
    const dist = vscode.Uri.joinPath(this.uri, "dist");
    const panel = vscode.window.createWebviewPanel(
      "scrapyard.sideChat",
      "側邊對話",
      vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [dist] },
    );
    const web = panel.webview;
    let current = thread;
    const refresh = (updated: SideChat) => {
      if (updated.sessionId !== sessionId || updated.sideId !== sideId)
        throw new Error("側邊對話識別碼不符。");
      if (updated.turns.length < current.turns.length) return;
      current = updated;
      panel.title = "側邊對話 · " + (current.turns[0]?.question || initial || parent).slice(0, 48);
      void web.postMessage({ type: "state", ...panelState(current, parent) });
    };
    this.panels.set(key, { panel, refresh });
    panel.onDidDispose(() => this.panels.delete(key));
    web.onDidReceiveMessage(async (msg) => {
      try {
        if (msg?.type === "ready") {
          refresh(current);
          if (initial) {
            await web.postMessage({ type: "start", id: sideId, question: initial });
            initial = "";
          }
          return;
        }
        if (msg?.type === "copy" && typeof msg.text === "string")
          return await vscode.env.clipboard.writeText(msg.text);
        if (msg?.id !== sideId) return;
        if (msg.type === "bringBack") {
          const answer = current.turns.find((t) => t.messageId === msg.messageId)?.answer;
          if (answer) await this.append(sessionId, answer);
        } else if (msg.type === "send") {
          const request = sideChatRequestSchema.parse({
            sessionId,
            sideId,
            sourceSeq: current.sourceSeq,
            excerpt: current.excerpt,
            messageId: msg.messageId,
            content: msg.content,
            previousTurns: current.turns.length,
          });
          const result = await this.client(sessionId).call("session.sideChat.ask", request);
          if (this.panels.get(key)?.panel !== panel) return;
          refresh(sideChatSchema.parse(result));
          await web.postMessage({ type: "sent", id: sideId, messageId: msg.messageId });
        }
      } catch (error) {
        if (this.panels.get(key)?.panel === panel)
          await web.postMessage({
            type: "error",
            id: sideId,
            messageId: msg?.messageId,
            message: error instanceof Error ? error.message : String(error),
          });
      }
    });
    web.html = chatHtml(web, dist);
  }
}
