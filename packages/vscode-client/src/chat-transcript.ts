import { chatLabels, codeCaption, displayLines } from "@scrapyard/client/presentation";
import { ChatAgents } from "./chat-agents.js";
import { splitMessage } from "./chat-content.js";
import type { ChatLine, ChatState } from "./chat-view.js";

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };
const api = acquireVsCodeApi();
function element<T extends HTMLElement>(selector: string) {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error("Missing " + selector);
  return el;
}
const title = element("#title"),
  log = element("#messages"),
  error = element("#error"),
  input = element<HTMLTextAreaElement>("textarea"),
  submit = element<HTMLButtonElement>("#send");
let id: string | null = null,
  busy = false,
  turn: { id: string; content: string; messageId: string } | undefined;
let side = false;
let latest = 0;
let selection: { sourceSeq: number; excerpt: string } | undefined;
function btw() {
  return !side && /^\/btw(?:\s|$)/i.test(input.value.trim());
}
function controls() {
  submit.disabled = !id || (busy && !btw()) || !input.value.trim();
  submit.textContent = btw() ? "在側邊提問" : busy ? "回覆中…" : chatLabels.send;
  input.disabled = !id;
}
element("#new").onclick = () => api.postMessage({ type: "new" });
element("form").onsubmit = (e) => {
  e.preventDefault();
  const content = input.value.trim();
  if (!id || !content) return;
  if (content.length > 16000) {
    error.textContent = "訊息最多 16,000 字";
    return;
  }
  if (btw()) {
    if (!latest) {
      error.textContent = "請先傳送一則主對話訊息。";
      return;
    }
    api.postMessage({
      type: "side",
      id,
      sourceSeq: latest,
      excerpt: "",
      question: content.slice(4).trim(),
      draft: content,
    });
    return;
  }
  if (busy) return;
  if (turn?.content !== content || turn.id !== id)
    turn = { id, content, messageId: crypto.randomUUID() };
  busy = true;
  controls();
  error.textContent = "";
  api.postMessage({ type: "send", ...turn });
};
input.oninput = controls;
input.onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    input.form?.requestSubmit();
  }
};
const drawer = element<HTMLDetailsElement>("#activity"),
  decisions = element("#decisions");
let decisionKey = "";
const rendered = new Map<number, HTMLElement>();
const agents = new ChatAgents(log);
const drafts = new Map<string, string>();
drawer.ontoggle = () => api.postMessage({ type: "diagnostics", id, open: drawer.open });
element("#selection").onclick = () => api.postMessage({ type: "selection", id });
element("#review").onclick = () => api.postMessage({ type: "review", id });
function button(label: string, fn: () => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.onclick = fn;
  return b;
}
function line(m: ChatLine) {
  const row = document.createElement("article"),
    who = document.createElement("strong");
  who.textContent = m.author;
  row.append(who);
  if (m.assistant && !m.failed) {
    const selectedText = () => {
      const range = window.getSelection();
      if (!range || !row.contains(range.anchorNode) || !row.contains(range.focusNode)) return "";
      return range.toString().trim();
    };
    if (!side) {
      row.dataset.vscodeContext = JSON.stringify({ webviewSection: "scrapyardReply" });
      row.oncontextmenu = () => {
        selection = { sourceSeq: m.seq, excerpt: selectedText() };
      };
    }
    const action = side
      ? button("帶回主對話草稿", () =>
          api.postMessage({ type: "bringBack", id, messageId: m.messageId }),
        )
      : button("側邊提問", () =>
          api.postMessage({
            type: "side",
            id,
            sourceSeq: m.seq,
            excerpt: selectedText(),
            question: "",
          }),
        );
    action.className = "aux";
    action.onmousedown = (event) => event.preventDefault();
    row.append(action);
  }
  for (const part of splitMessage(m.content)) {
    if (part.kind === "text") {
      const text = document.createElement("div");
      text.className = "prose";
      text.textContent = displayLines(part.text);
      row.append(text);
      continue;
    }
    const group = document.createElement("details"),
      summary = document.createElement("summary"),
      pre = document.createElement("pre"),
      code = document.createElement("code");
    group.className = "codepanel";
    group.open = true;
    summary.className = "sy-code-label";
    summary.textContent = codeCaption(part.language, part.text);
    code.textContent = displayLines(part.text);
    pre.append(code);
    group.append(
      summary,
      button("複製程式碼", () => api.postMessage({ type: "copy", text: part.text })),
      pre,
    );
    row.append(group);
  }
  return row;
}
function renderDecisions(state: ChatState) {
  const key = JSON.stringify([state.id, state.planPending, state.planSeq, state.approvals]);
  if (key === decisionKey) return;
  decisionKey = key;
  decisions.replaceChildren();
  const items: { id: string | null; label: string }[] = state.approvals.map((a) => ({
    id: a.id,
    label: a.tool + " · " + a.summary,
  }));
  if (state.planPending && state.planSeq)
    items.unshift({ id: null, label: chatLabels.planApproval + " · 可在任務進度檢視步驟" });
  for (const item of items) {
    const p = document.createElement("p");
    p.textContent = item.label;
    const act = (approved: boolean) =>
      api.postMessage({
        type: "decision",
        id: state.id,
        approval: item.id,
        approved,
        ...(item.id ? {} : { planSeq: state.planSeq }),
      });
    decisions.append(
      p,
      button(item.id ? chatLabels.allowOnce : chatLabels.approvePlan, () => act(true)),
      button(item.id ? chatLabels.rejectOnce : chatLabels.rejectPlan, () => act(false)),
    );
  }
}
window.addEventListener("message", ({ data }) => {
  if (data.type === "state") {
    const s = data as ChatState;
    const switched = id !== s.id,
      atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 32;
    if (switched) {
      if (id) drafts.set(id, input.value);
      busy = false;
      selection = undefined;
      turn = undefined;
      input.value = drafts.get(s.id ?? "") ?? "";
      error.textContent = "";
      agents.clear();
      rendered.clear();
      log.replaceChildren();
      drawer.open = false;
      element<HTMLDetailsElement>(".sy-output").open = false;
      element(".activity-rows").replaceChildren();
    }
    id = s.id;
    side = !!s.side;
    latest = s.lines.findLast((line) => !line.failed)?.seq ?? 0;
    const source = element("#source");
    source.hidden = !s.side?.excerpt;
    if (source.textContent !== (s.side?.excerpt ?? "")) source.textContent = s.side?.excerpt ?? "";
    input.placeholder = side ? "就這段內容追問…" : "輸入訊息，或用 /btw 在側邊提問…";
    if (side && switched) input.focus();
    title.textContent = id ? s.title || s.project || "新對話" : "從對話清單開啟對話";
    element("#new").hidden = !!id;
    drawer.hidden = !id || side;
    element("#selection").hidden = element("#review").hidden = !s.project;
    const progress = [s.project, s.progress].filter(Boolean).join(" · ");
    element("#progress").dataset.tone = s.tone;
    if (element("#progress").textContent !== progress) element("#progress").textContent = progress;
    const output = side ? undefined : s.output;
    const summary = element(".sy-output");
    summary.hidden = !output;
    summary.dataset.tone = output?.tone ?? "";
    element(".sy-output b").textContent = output?.cap ?? "";
    const notice = element(".sy-output span");
    if (notice.textContent !== (output?.status ?? "")) notice.textContent = output?.status ?? "";
    element(".sy-output p").textContent = output?.detail ?? "";
    renderDecisions(s);
    let changed = false;
    // Reconcile by immutable event sequence. Background updates leave code selection,
    // expanded state, active focus and the reader's scroll anchor alone.
    for (let i = s.lines.length - 1, next: HTMLElement | null = null; i >= 0; i--) {
      const msg = s.lines[i];
      if (!msg) continue;
      let row = rendered.get(msg.seq);
      if (!row) {
        row = line(msg);
        rendered.set(msg.seq, row);
        log.insertBefore(row, next);
        changed = true;
      }
      next = row;
    }
    const delegated = agents.update(
      side || !id ? [] : (s.agentActivity ?? []),
      rendered,
      data.showAgent,
    );
    if (!agents.reading && (((changed || delegated) && atEnd) || switched))
      log.scrollTop = log.scrollHeight;
  } else if (data.type === "askSelection" && !side && selection && id) {
    api.postMessage({ type: "side", id, ...selection, question: "" });
    selection = undefined;
  } else if (data.type === "sideOpened" && !side && id === data.id) {
    if (input.value.trim() === data.draft) input.value = "";
    error.textContent = "";
  } else if (data.type === "start" && side && id === data.id) {
    input.value = data.question;
    input.form?.requestSubmit();
  } else if (data.type === "appendAnswer" && !side && id === data.id) {
    input.value += (input.value ? "\n\n" : "") + data.text;
    input.focus();
  } else if (data.type === "diagnostics" && id === data.id && drawer.open) {
    const rows = (
      data.events as { createdAt: number; eventType: string; sourceClient: string }[]
    ).map((e) => {
      const el = document.createElement("div");
      el.textContent =
        new Date(e.createdAt).toLocaleTimeString() + " · " + e.eventType + " · " + e.sourceClient;
      return el;
    });
    element(".activity-rows").replaceChildren(...rows);
  } else if (data.type === "selection" && id === data.id && typeof data.text === "string") {
    input.setRangeText(data.text, input.selectionStart, input.selectionEnd, "end");
    input.focus();
  } else if (data.type === "sent" && id === data.id && turn?.messageId === data.messageId) {
    if (input.value.trim() === turn?.content) input.value = "";
    turn = undefined;
    busy = false;
  } else if (data.type === "error" && (!data.id || id === data.id)) {
    error.textContent = data.message;
    if (!data.messageId || data.messageId === turn?.messageId) busy = false;
  }
  controls();
});
controls();
api.postMessage({ type: "ready" });
