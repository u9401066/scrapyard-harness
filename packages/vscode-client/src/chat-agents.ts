// SPDX-License-Identifier: Apache-2.0
import type { AgentActivityGroup, AgentActivityRow } from "@scrapyard/client/presentation";
import "./chat-agents.css";

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", css = "") {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (css) el.className = css;
  return el;
}

function icon(index: number) {
  const glyph = node("span", "", "agent-glyph");
  glyph.dataset.color = String(index % 4);
  glyph.setAttribute("aria-hidden", "true");
  return glyph;
}

function status(row: AgentActivityRow) {
  const badge = node("span", row.status, "sy-state");
  badge.dataset.tone = row.tone;
  return badge;
}

// This surface accepts only the shared, public projection. There is no host
// message bridge in the agent view and no route back to a model or tool.
export class ChatAgents {
  private readonly groups = new Map<string, HTMLDetailsElement>();
  private readonly rows = new Map<string, { row: AgentActivityRow; button: HTMLButtonElement }>();
  private readonly dialog = node("dialog", "", "agent-detail");
  private readonly content = node("div", "", "agent-history");
  private current: string | undefined;

  get reading() {
    return this.dialog.open;
  }

  constructor(private readonly log: HTMLElement) {
    const back = node("button", "← 返回對話");
    back.type = "button";
    back.onclick = () => this.close();
    const header = node("header");
    header.append(back, node("span", "代理活動 · 唯讀"));
    this.content.tabIndex = 0;
    this.dialog.setAttribute("aria-label", "代理活動");
    this.dialog.append(header, this.content);
    this.dialog.oncancel = (event) => {
      event.preventDefault();
      this.close();
    };
    document.body.append(this.dialog);
  }

  private close() {
    this.dialog.close();
    this.current = undefined;
    this.content.replaceChildren();
  }

  clear() {
    this.close();
    for (const group of this.groups.values()) group.remove();
    this.groups.clear();
    this.rows.clear();
  }

  update(groups: AgentActivityGroup[], messages: Map<number, HTMLElement>, showAgent?: string) {
    if (!groups.length) {
      if (this.groups.size) this.clear();
      return false;
    }
    const added = groups.some((group) => !this.groups.has(group.key));
    const obsolete = new Set(this.groups.keys());
    const removed = new Set(this.rows.keys());
    const focus = document.activeElement;
    const after = new Map<HTMLElement | null, HTMLDetailsElement>();
    for (const group of groups) {
      obsolete.delete(group.key);
      let panel = this.groups.get(group.key);
      if (!panel) {
        panel = node("details", "", "agent-group");
        panel.append(node("summary"), node("div", "", "agent-rows"));
        this.groups.set(group.key, panel);
      }
      // A missing or unloaded anchor belongs above the visible transcript.
      const anchor = group.anchor === null ? null : (messages.get(group.anchor) ?? null);
      const previous = after.get(anchor) ?? anchor;
      const next = previous ? previous.nextElementSibling : this.log.firstElementChild;
      if (next !== panel) this.log.insertBefore(panel, next);
      after.set(anchor, panel);

      const icons = node("span", "", "agent-icons");
      icons.append(...group.runs.slice(0, 4).map((_, index) => icon(index)));
      const preview = node("span", group.label);
      preview.append(
        node(
          "small",
          [group.summary, group.omitted > 0 ? "另有 " + group.omitted + " 次較早的執行未顯示" : ""]
            .filter(Boolean)
            .join(" · "),
        ),
      );
      panel.querySelector("summary")!.replaceChildren(icons, preview);
      const list = panel.lastElementChild!;
      group.runs.forEach((row, index) => {
        removed.delete(row.id);
        const button = this.rows.get(row.id)?.button ?? node("button", "", "agent-row");
        button.type = "button";
        button.setAttribute("aria-haspopup", "dialog");
        button.onclick = () => this.open(row.id);
        const heading = node("span");
        heading.append(icon(index), node("strong", row.name), status(row));
        const latest = row.events.at(-1);
        const activity =
          row.tone === "active" && latest
            ? [latest.label, latest.detail].filter(Boolean).join(" · ")
            : row.summary || latest?.label || "";
        button.replaceChildren(
          heading,
          node("small", row.task, "agent-brief"),
          node("small", activity, "agent-brief"),
          ...row.messages.slice(-2).map((text) => node("small", text, "agent-note")),
        );
        if (list.children[index] !== button)
          list.insertBefore(button, list.children[index] ?? null);
        this.rows.set(row.id, { row, button });
      });
    }
    for (const id of removed) {
      this.rows.get(id)?.button.remove();
      this.rows.delete(id);
    }
    for (const key of obsolete) {
      this.groups.get(key)?.remove();
      this.groups.delete(key);
    }
    if (
      focus instanceof HTMLElement &&
      this.log.contains(focus) &&
      document.activeElement !== focus
    )
      focus.focus({ preventScroll: true });
    if (showAgent && this.rows.has(showAgent)) this.open(showAgent, true);
    else if (this.current) {
      const entry = this.rows.get(this.current);
      if (entry) this.renderHistory(entry.row);
      else this.close();
    }
    return added;
  }

  private open(id: string, jump = false) {
    const entry = this.rows.get(id);
    if (!entry) return;
    if (this.dialog.open) this.close();
    const group = entry.button.closest("details")!;
    group.open = true;
    entry.button.focus({ preventScroll: true });
    if (jump) entry.button.scrollIntoView({ block: "nearest" });
    this.current = id;
    this.renderHistory(entry.row);
    this.dialog.showModal();
    this.content.scrollTop = 0;
  }

  private renderHistory(row: AgentActivityRow) {
    const top = this.content.scrollTop;
    const heading = node("h2", row.name);
    heading.append(status(row));
    const parent = row.parentId ? this.rows.get(row.parentId)?.row.name : undefined;
    const timeline = node("ol");
    for (const event of row.events) {
      const item = node("li");
      const label = node("strong", event.label, "sy-state");
      label.dataset.tone = event.tone;
      item.append(label, node("time", event.at));
      if (event.detail) item.append(node("p", event.detail));
      timeline.append(item);
    }
    this.content.replaceChildren(
      heading,
      node(
        "small",
        [parent ? "由 " + parent + " 指派" : "", row.usage].filter(Boolean).join(" · "),
      ),
      node("p", row.task),
      ...(row.summary ? [node("small", row.summary)] : []),
      node("p", row.verdict, "agent-verdict"),
      node("h3", "活動紀錄"),
      node("small", row.omitted > 0 ? "較早的 " + row.omitted + " 筆活動未顯示" : ""),
      timeline.childElementCount ? timeline : node("p", "尚無可顯示的活動紀錄。"),
    );
    this.content.scrollTop = top;
  }
}
