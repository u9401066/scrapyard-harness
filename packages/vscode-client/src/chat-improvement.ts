// SPDX-License-Identifier: Apache-2.0
import { randomBytes } from "node:crypto";
import type { presentImprovement } from "@scrapyard/client/presentation";
import * as vscode from "vscode";

export type ImprovementView = ReturnType<typeof presentImprovement>;
export type PanelProgress = Omit<ImprovementView, "details" | "pending">;

export function improvementText(view: ImprovementView) {
  return [
    view.title,
    view.summary,
    view.checked,
    view.note,
    view.missing,
    ...(view.quality ? [view.quality.label, view.quality.summary, view.quality.issues] : []),
    ...view.pending.map((row) => ["待人工審查", row.model, row.title, row.time].join(" · ")),
    ...view.threads.flatMap((thread) => [
      "",
      [thread.area, thread.title, thread.status, thread.target].filter(Boolean).join(" · "),
      thread.summary,
      "下一步　" + thread.next,
      ...thread.runs.flatMap((run) => [
        ["", run.time, run.model, run.action, run.status].join("　"),
        ...[run.reason, run.changes, run.inspection, ...run.events.map((e) => e.description)]
          .filter(Boolean)
          .map((line) => "    " + line),
        ...run.lines.map((line) => "    " + line),
      ]),
    ]),
    ...view.workers.flatMap((worker) => ["", worker.title, ...worker.lines]),
    ...view.directions,
  ].join("\n");
}

// The host sends presentation data only. No navigation, chat, file, tool,
// or session commands are exposed by this panel.
export class ImprovementPanel {
  private panel: vscode.WebviewPanel | undefined;
  private current: PanelProgress | undefined;

  constructor(
    private readonly uri: vscode.Uri,
    private readonly text: vscode.OutputChannel,
  ) {}

  update(view?: ImprovementView) {
    // A run also appears in details and pending. Only send its grouped copy.
    if (view) {
      const { details, pending, ...grouped } = view;
      this.current = grouped;
    } else {
      this.current = undefined;
    }
    this.sync();
  }

  private sync() {
    if (this.panel)
      void this.panel.webview.postMessage({ type: "progress", view: this.current ?? null });
  }

  show() {
    if (!this.current) return;
    if (this.panel) return this.panel.reveal(undefined, true);
    const dist = vscode.Uri.joinPath(this.uri, "dist");
    try {
      const panel = vscode.window.createWebviewPanel(
        "scrapyard.improvement",
        "自主改進",
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [dist] },
      );
      this.panel = panel;
      panel.onDidDispose(() => {
        if (this.panel === panel) this.panel = undefined;
      });
      panel.webview.onDidReceiveMessage((message) => {
        if (this.panel !== panel) return;
        if (message?.type === "ready") this.sync();
        if (message?.type === "report" && this.current) this.text.show(true);
      });
      panel.webview.html = improvementHtml(panel.webview, dist);
    } catch {
      this.panel?.dispose();
      this.panel = undefined;
      void vscode.window.showWarningMessage("無法開啟自主改進面板，已開啟文字紀錄。");
      this.text.show(true);
    }
  }

  dispose() {
    this.panel?.dispose();
    this.panel = undefined;
    this.current = undefined;
  }
}

export function improvementHtml(web: vscode.Webview, dist: vscode.Uri) {
  const nonce = randomBytes(18).toString("hex");
  return `<!doctype html><html lang="zh-Hant"><head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${web.cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
  <link rel="stylesheet" href="${web.asWebviewUri(vscode.Uri.joinPath(dist, "chat-webview.css"))}">
  <style nonce="${nonce}">
    *{box-sizing:border-box}
    [hidden]{display:none!important}
    body{margin:0 auto;max-width:64rem;padding:1.2em;color:var(--sy-text);background:var(--sy-canvas);
      font:var(--vscode-font-size,13px)/1.6 var(--vscode-font-family,system-ui);overflow-wrap:anywhere}
    header,nav,.meta{display:flex;align-items:center;flex-wrap:wrap;gap:.45em 1em}
    h1{font-size:1.4em;margin:0 auto 0 0}
    button,summary{color:inherit;font:inherit;cursor:pointer}
    button{padding:.45em .6em;border:0;background:transparent;color:var(--sy-muted)}
    button:hover,summary:hover{background:var(--vscode-list-hoverBackground,#8882)}
    button[aria-pressed=true]{color:var(--sy-accent);box-shadow:inset 0 -2px var(--sy-accent)}
    nav{margin-top:.6em;gap:.3em}
    #sync,.meta,#scheduling,pre{color:var(--sy-muted);font-size:.95em}
    #sync{display:flex;flex-wrap:wrap;gap:.1em 1em;margin:.3em 0}#notice{color:var(--sy-attention)}
    summary{padding:.8em .2em}summary::marker{color:var(--sy-muted)}
    details{border-top:1px solid var(--sy-border)}
    summary strong{font-size:1.08em}summary .meta{margin:.3em 0 0 1.25em}
    .context{padding:0 .6em .85em 1.4em}p{margin:0 0 .35em}
    .next{color:var(--sy-accent);font-weight:500}
    .runs{margin:.1em 0 1.1em 1.9em;border-left:1px solid var(--sy-border)}
    .runs details{border-top:0;position:relative;padding-left:1.25em}
    .runs details::before{content:"";position:absolute;left:-.28em;top:1.13em;border-radius:50%;width:.51em;height:.51em;background:var(--sy-accent)}
    .runs summary{padding:.55em .15em}.runs p{margin-left:1.2em;color:var(--sy-muted)}
    .runs li{margin:.4em 0}.runs ol{margin:0;padding:0 .1em .6em 1.3em;list-style:none}
    .runs li .meta{row-gap:0}
    .runs code{display:block;color:var(--sy-muted);font-size:.92em}
    .runs summary .reason{display:block;margin-left:1.25em}
    pre{font:var(--vscode-editor-font-size,12px)/1.7 var(--vscode-editor-font-family,monospace);white-space:pre-wrap;
      margin:.5em 0 .8em;padding:.75em;background:var(--vscode-textCodeBlock-background,#8881)}
    code{font-family:var(--vscode-editor-font-family,monospace)}
    #scheduling p{margin:.5em 0;white-space:pre-line}
    @media(max-width:420px){body{padding:.8em}.runs{margin-left:.55em}.context{padding-left:.6em}}
  </style>
  </head><body data-sy-shell>
  <header><h1>自主改進</h1><button id="text" type="button" disabled>開啟文字紀錄</button></header>
  <p id="sync" role="status">等待進度回報</p><p id="notice"></p>
  <nav aria-label="改進篩選" hidden><button id="all" type="button">全部</button><button id="review" type="button">待審</button><button id="attention" type="button">需處理</button></nav>
  <main id="improvement"></main>
  <details id="scheduling" hidden><summary>模型派工與額度</summary><section></section></details>
  <script nonce="${nonce}" src="${web.asWebviewUri(vscode.Uri.joinPath(dist, "chat-webview.js"))}"></script>
  </body></html>`;
}
