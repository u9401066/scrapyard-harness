import { randomBytes } from "node:crypto";
import {
  type AgentActivityGroup,
  chatLabels,
  type presentOutput,
} from "@scrapyard/client/presentation";
import type { DiagnosticEvent } from "@scrapyard/protocol";
import * as vscode from "vscode";

export type ChatLine = {
  seq: number;
  assistant?: boolean;
  failed?: boolean;
  messageId?: string;
  author: string;
  content: string;
};
export type ChatState = {
  id: string | null;
  project: string;
  title: string;
  progress: string;
  output?: ReturnType<typeof presentOutput>;
  tone: string;
  lines: ChatLine[];
  agentActivity?: AgentActivityGroup[];
  side?: { sourceSeq: number; excerpt: string };
  planPending: boolean;
  planSeq?: number;
  approvals: { id: string; summary: string; tool: string }[];
};

export class ChatView implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private ready = false;
  private requestedRun: { id: string; runId: string } | undefined;
  private diagnosticsOpen = false;
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly state: () => ChatState,
    private readonly send: (id: string, content: string, messageId: string) => Promise<void>,
    private readonly diagnostics: () => DiagnosticEvent[],
    private readonly resolve: (
      approval: string | null,
      approved: boolean,
      planSeq?: number,
    ) => Promise<void>,
    private readonly selection: () => Promise<string>,
    private readonly openSide: (sourceSeq: number, excerpt: string, question: string) => void,
  ) {}

  async askSelection() {
    await this.view?.webview.postMessage({ type: "askSelection" });
  }

  async appendAnswer(id: string, text: string) {
    await vscode.commands.executeCommand("scrapyard.chat.focus");
    if (
      id !== this.state().id ||
      !this.view ||
      !(await this.view.webview.postMessage({ type: "appendAnswer", id, text }))
    )
      throw new Error("請先開啟原本的主對話。");
  }

  updateDiagnostics() {
    if (this.view && this.diagnosticsOpen)
      void this.view.webview.postMessage({
        type: "diagnostics",
        id: this.currentId,
        events: this.diagnostics(),
      });
  }
  private currentId: string | null = null;

  // The Task Route can be visible before VS Code creates the chat Webview.
  // Deliver this one-shot navigation with its matching, verified snapshot.
  revealAgent(id: string, runId: string) {
    if (id !== this.state().id) return;
    this.requestedRun = { id, runId };
    if (this.ready) this.update();
  }

  update() {
    if (!this.view) return;
    const state = this.state();
    if (state.id !== this.currentId) this.diagnosticsOpen = false;
    this.currentId = state.id;
    const target = this.requestedRun;
    const showAgent =
      this.ready &&
      target &&
      target.id === state.id &&
      state.agentActivity?.some((group) => group.runs.some((row) => row.id === target.runId))
        ? target.runId
        : undefined;
    if (this.ready || target?.id !== state.id) this.requestedRun = undefined;
    void this.view.webview.postMessage({
      type: "state",
      ...state,
      ...(showAgent ? { showAgent } : {}),
    });
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    this.ready = false;
    const web = view.webview,
      dist = vscode.Uri.joinPath(this.extensionUri, "dist");
    web.options = { enableScripts: true, localResourceRoots: [dist] };
    web.onDidReceiveMessage(async (msg) => {
      try {
        if (this.view !== view) return;
        if (msg?.type === "ready") {
          this.ready = true;
          return this.update();
        }
        if (msg?.type === "copy" && typeof msg.text === "string") {
          await vscode.env.clipboard.writeText(msg.text);
        } else if (msg?.type === "diagnostics" && msg.id === this.currentId) {
          this.diagnosticsOpen = msg.open === true;
          this.updateDiagnostics();
        } else if (msg?.type === "selection" && msg.id && msg.id === this.currentId) {
          const text = await this.selection();
          await web.postMessage({ type: "selection", id: msg.id, text });
        } else if (msg?.type === "review" && msg.id && msg.id === this.currentId) {
          await vscode.commands.executeCommand("scrapyard.reviewCheckpoint");
        } else if (
          msg?.type === "decision" &&
          msg.id &&
          msg.id === this.currentId &&
          typeof msg.approved === "boolean"
        ) {
          const state = this.state();
          if (
            msg.approval === null
              ? !state.planPending || !state.planSeq || msg.planSeq !== state.planSeq
              : !state.approvals.some((a) => a.id === msg.approval)
          )
            return;
          await this.resolve(msg.approval, msg.approved, state.planSeq);
        } else if (
          msg?.type === "side" &&
          msg.id &&
          msg.id === this.state().id &&
          typeof msg.excerpt === "string" &&
          typeof msg.question === "string"
        ) {
          this.openSide(msg.sourceSeq, msg.excerpt, msg.question);
          await web.postMessage({ type: "sideOpened", id: msg.id, draft: msg.draft });
        } else if (msg?.type === "new") {
          await vscode.commands.executeCommand("scrapyard.newChat");
        } else if (
          msg?.type === "send" &&
          typeof msg.content === "string" &&
          typeof msg.id === "string" &&
          typeof msg.messageId === "string"
        ) {
          if (msg.id !== this.state().id) throw new Error("The selected conversation changed");
          await this.send(msg.id, msg.content, msg.messageId);
          await web.postMessage({ type: "sent", messageId: msg.messageId, id: msg.id });
        }
      } catch (error) {
        await web.postMessage({
          type: "error",
          messageId: msg?.messageId,
          id: msg?.id,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    });
    view.onDidDispose(() => {
      if (this.view === view) {
        this.view = undefined;
        this.ready = false;
        this.diagnosticsOpen = false;
      }
    });
    web.html = chatHtml(web, dist);
  }
}

export function chatHtml(web: vscode.Webview, dist: vscode.Uri) {
  const nonce = randomBytes(18).toString("hex");
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${web.cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}'"><link rel="stylesheet" href="${web.asWebviewUri(vscode.Uri.joinPath(dist, "chat-webview.css"))}"><style nonce="${nonce}">
    *{box-sizing:border-box}body{padding:10px;color:var(--vscode-foreground);font:var(--vscode-font-size,13px)/1.5 var(--vscode-font-family,system-ui);margin:0;height:100vh;display:flex;flex-direction:column;gap:10px}button,textarea{font:inherit;color:inherit}button{background:var(--vscode-button-secondaryBackground);border:1px solid var(--vscode-contrastBorder,transparent);padding:4px 9px;cursor:pointer}pre{overflow-x:auto;background:var(--vscode-textCodeBlock-background,#7771);padding:.6em}button:disabled{opacity:.5}#messages{overflow:auto;flex:1}article{padding:8px 0;border-top:1px solid var(--vscode-panel-border)}article p{white-space:pre-wrap;overflow-wrap:anywhere;margin:5px 0}textarea{width:100%;resize:vertical;background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border,var(--vscode-panel-border));padding:7px}strong{font-weight:600}#error{color:var(--vscode-errorForeground)}#send{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
    .codepanel{margin:.55em 0;background:var(--vscode-textCodeBlock-background);border:1px solid var(--vscode-panel-border);border-radius:4px;overflow:hidden}.codepanel summary, #activity summary{cursor:pointer}.codepanel summary{padding:3px 7px;font-family:var(--vscode-editor-font-family,monospace)}.codepanel pre{margin:0;white-space:pre}.codepanel button{float:right}.prose{white-space:pre-wrap;overflow-wrap:anywhere}.activity-rows{max-height:110px;overflow:auto;font:11px/1.5 var(--vscode-editor-font-family,monospace)}#activity{border-top:1px solid var(--vscode-panel-border)}#decisions:not(:empty){padding:6px;border-left:2px solid var(--vscode-editorWarning-foreground)}#error:empty{display:none}#messages{min-height:4em}#progress:empty{display:none}.actions{display:flex;flex-wrap:wrap;gap:4px}
    [hidden]{display:none!important}body{padding:14px;gap:8px}#title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    button{border-radius:3px}button:hover:not(:disabled){background:var(--vscode-button-secondaryHoverBackground)}button:focus-visible,textarea:focus{outline:1px solid var(--vscode-focusBorder)}
    #source{margin:2px 0 6px;border-left:3px solid var(--vscode-textLink-foreground);background:var(--vscode-textBlockQuote-background);padding:8px 12px;max-height:22vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
    .aux{background:transparent;color:var(--vscode-textLink-foreground);padding:2px 4px;float:right;font-size:.93em}article{display:flow-root;padding:12px 0}article .prose{margin:6px 0;clear:both}
    #decisions:empty{display:none}#send{margin-left:auto}textarea{border-radius:5px;display:block;margin-bottom:7px}#progress{color:var(--vscode-descriptionForeground)}
    </style></head><body data-sy-shell><strong id="title">尚未選擇對話</strong><blockquote id="source" hidden></blockquote><button id="new">開始新對話</button><small class="sy-state" id="progress" role="status"></small>
    <details class="sy-output" aria-label="模型輸出紀錄" hidden>
      <summary><b></b> <span aria-live="polite"></span></summary>
      <p></p>
    </details><div id="decisions"></div><div id="messages" role="log" aria-label="對話紀錄" aria-live="polite"></div><details id="activity"><summary>${chatLabels.diagnostics}</summary><div class="activity-rows"></div></details><form><textarea aria-label="訊息" rows="3" placeholder="輸入訊息…"></textarea><div class="actions"><button type="button" id="selection">加入選取程式碼</button><button type="button" id="review">${chatLabels.changes}</button><button id="send" disabled>${chatLabels.send}</button></div></form><div role="alert" id="error"></div><script nonce="${nonce}" src="${web.asWebviewUri(vscode.Uri.joinPath(dist, "chat-webview.js"))}"></script></body></html>`;
}
