// SPDX-License-Identifier: Apache-2.0
import type { PanelProgress } from "./chat-improvement.js";

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };
const api = acquireVsCodeApi();
const main = document.querySelector("main")!;
const plain = document.querySelector<HTMLButtonElement>("#text")!;
const filters = document.querySelector("nav")!;
const all = document.querySelector("#all")!;
const review = document.querySelector("#review")!;
const attention = document.querySelector("#attention")!;
const status = document.querySelector("#sync")!;
const notice = document.querySelector("#notice")!;
const schedule = document.querySelector<HTMLDetailsElement>("#scheduling")!;
let current: PanelProgress | null = null;
let selected = all;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", css = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  if (css) el.className = css;
  return el;
}

function disclosure(key: string, open: boolean) {
  const item = element("details");
  item.dataset.key = key;
  item.open = open;
  item.append(element("summary"));
  return item;
}

// The receipts can change while someone is inspecting a different run. Keep
// native disclosures, keyboard focus and reading position across snapshots.
function paint(view: PanelProgress | null) {
  const focus = document.activeElement;
  const offset = window.scrollY;
  const wasEmpty = !current?.threads.length;
  current = view;
  plain.disabled = !view;
  filters.hidden = !view;
  schedule.hidden = !view?.quality && !view?.workers.length && !view?.directions.length;
  if (!view) {
    main.replaceChildren();
    schedule.querySelector("section")!.replaceChildren();
    status.textContent = "等待服務重新回報進度";
    notice.textContent = "";
    return;
  }
  status.replaceChildren(element("span", view.label), element("span", view.checked));
  notice.textContent = [view.missing, view.note].filter(Boolean).join(" ");
  const rows = view.threads;
  all.textContent = "全部 " + rows.length;
  review.textContent = "待審 " + rows.filter((row) => row.pending).length;
  attention.textContent = "需處理 " + rows.filter((row) => row.attention).length;
  for (const filter of [all, review, attention])
    filter.setAttribute("aria-pressed", String(selected === filter));
  const old = new Map(
    Array.from(main.querySelectorAll("details"), (item) => [item.dataset.key, item]),
  );
  const nodes: HTMLElement[] = rows.map((thread, index) => {
    const key = "thread-" + thread.id;
    const item = old.get(key) ?? disclosure(key, wasEmpty && index === 0);
    item.hidden =
      selected === review ? !thread.pending : selected === attention && !thread.attention;
    const summary = item.querySelector("summary")!;
    const meta = element("span", "", "meta");
    const state = element(
      "span",
      [thread.status, thread.signal].filter(Boolean).join(" · "),
      "sy-state",
    );
    state.dataset.tone = thread.tone;
    meta.append(
      state,
      element("span", thread.area),
      element("span", thread.runs.length + " 輪"),
      element("span", thread.models),
    );
    if (thread.target) meta.append(element("code", thread.target));
    summary.replaceChildren(element("strong", thread.title), meta);
    const context = element("div", "", "context");
    context.append(element("p", thread.summary), element("p", "下一步　" + thread.next, "next"));
    const runs = element("div", "", "runs");
    for (const run of thread.runs) {
      const id = "run-" + run.id;
      const row = old.get(id) ?? disclosure(id, false);
      const title = row.querySelector("summary")!;
      title.replaceChildren(
        element("b", run.model + " · " + run.action),
        element(
          "span",
          [run.time, run.status, run.pendingReview ? "待人工審查" : ""].filter(Boolean).join(" · "),
          "meta",
        ),
        element("span", run.reason, "reason"),
      );
      const evidence = element("ol");
      for (const event of run.events) {
        const item = element("li");
        item.append(element("b", event.description || event.title));
        const meta = element("span", "", "meta");
        if (event.description) meta.append(element("span", event.title));
        if (event.usage) meta.append(element("span", event.usage));
        if (meta.childElementCount) item.append(meta);
        if (event.tools) item.append(element("code", event.tools));
        evidence.append(item);
      }
      row.replaceChildren(
        title,
        ...[run.changes, run.inspection, ...run.trace]
          .filter(Boolean)
          .map((text) => element("p", text)),
        evidence,
        element(
          "pre",
          [
            run.stage,
            run.usage.join(" · "),
            run.diagnostics,
            run.checks.map((check) => check.label).join(" · "),
          ].join("\n"),
        ),
      );
      runs.append(row);
    }
    item.replaceChildren(summary, context, runs);
    return item;
  });
  if (!nodes.some((item) => !item.hidden))
    nodes.push(
      element("p", selected === all ? "尚無可顯示的執行紀錄。" : "目前沒有符合條件的項目。"),
    );
  main.replaceChildren(...nodes);
  schedule
    .querySelector("section")!
    .replaceChildren(
      element("p", view.summary),
      ...(view.quality
        ? [element("p", [view.quality.label, view.quality.summary, view.quality.issues].join("\n"))]
        : []),
      ...view.workers.map((worker) => element("p", [worker.title, ...worker.lines].join("\n"))),
      ...view.directions.map((line) => element("p", line)),
    );
  if (focus instanceof HTMLElement && focus !== document.body && focus.isConnected)
    focus.focus({ preventScroll: true });
  window.scrollTo(0, offset);
}

plain.addEventListener("click", () => api.postMessage({ type: "report" }));
for (const filter of [all, review, attention]) {
  filter.addEventListener("click", () => {
    selected = filter;
    paint(current);
    if (!main.querySelector(":scope > details:not([hidden])[open]")) {
      const first = main.querySelector<HTMLDetailsElement>(":scope > details:not([hidden])");
      if (first) first.open = true;
    }
  });
}
window.addEventListener("message", ({ data }) => {
  if (data?.type === "progress") paint(data.view);
});
api.postMessage({ type: "ready" });
