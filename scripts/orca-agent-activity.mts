// SPDX-License-Identifier: Apache-2.0
// Exercise two already-paired profiles on one disposable session. Persist only aggregate UI metrics.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { ConsoleMessage, Locator, Page } from "playwright";
import type { EventStore } from "../packages/server/src/store/event-store.ts";

// Let the chat's resize observer and sticky composer finish positioning after a live update.
async function settle(target: Locator) {
  await target.waitFor();
  await target.evaluate(
    (el) =>
      new Promise<void>((resolve) => {
        const view = el.ownerDocument.defaultView;
        view.requestAnimationFrame(() => view.requestAnimationFrame(() => resolve()));
      }),
  );
}

function observeControls(page: Page, device: string, folder?: string) {
  const metrics = {
    viewport: page.viewportSize(),
    clicks: 0,
    scrolls: 0,
    scrolledPx: 0,
    overflowPx: 0,
    minTextPx: Number.POSITIVE_INFINITY,
    consoleErrors: 0,
    pageErrors: 0,
  };
  const onError = () => metrics.pageErrors++;
  const onConsole = (msg: ConsoleMessage) => {
    if (msg.type() === "error") metrics.consoleErrors++;
  };
  page.on("pageerror", onError);
  page.on("console", onConsole);
  const capture = async (step: string) => {
    if (folder)
      await page.screenshot({
        path: resolve(folder, `agent-activity-${device}-${step}.png`),
        animations: "disabled",
      });
    const extra = await page
      .locator(
        "html,[data-agent-group],[data-agent-open],[data-agent-detail][open],[data-agent-event]",
      )
      .evaluateAll((items) => Math.max(0, ...items.map((el) => el.scrollWidth - el.clientWidth)));
    metrics.overflowPx = Math.max(metrics.overflowPx, extra);
    const minText = await page
      .locator(
        "[data-agent-group] span, [data-agent-message], [data-agent-detail] :is(span,time,p,h2,h3)",
      )
      .evaluateAll((items) =>
        Math.min(
          ...items
            .filter((el) => el.getClientRects().length && el.textContent?.trim())
            .map((el) =>
              Number.parseFloat(el.ownerDocument.defaultView.getComputedStyle(el).fontSize),
            ),
        ),
      );
    metrics.minTextPx = Math.min(metrics.minTextPx, minText);
    assert.ok(metrics.overflowPx <= 1, `${device} activity overflows horizontally`);
    assert.equal(await page.locator("vite-error-overlay").count(), 0);
  };
  // A visible box can be behind the composer or outside a nested scroll pane.
  const position = (target: Locator) =>
    target.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const root = el.getRootNode();
      const x = (rect.left + rect.right) / 2;
      return {
        top: rect.top,
        readable:
          rect.left >= 0 &&
          rect.right <= el.ownerDocument.documentElement.clientWidth &&
          [rect.top + 1, rect.bottom - 1].every((y) => el.contains(root.elementFromPoint(x, y))),
      };
    });
  const reveal = async (target: Locator) => {
    await target.waitFor();
    const before = await position(target);
    if (before.readable) return;
    await target.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    const after = await position(target);
    metrics.scrolls++;
    metrics.scrolledPx += Math.round(Math.abs(before.top - after.top));
    assert.ok(after.readable, `${device} activity remains obscured after scrolling`);
  };
  const click = async (target: Locator) => {
    await reveal(target);
    await target.click();
    metrics.clicks++;
  };
  return {
    metrics,
    capture,
    position,
    reveal,
    click,
    dispose() {
      page.off("pageerror", onError);
      page.off("console", onConsole);
    },
  };
}

type ActivityFixture = {
  coder: string;
  explorer: string;
  start: number;
  explorerResult: number;
  dispatched: number;
  receipt: number;
  title: string;
};

function observe(page: Page, device: "desktop" | "mobile", sid: string, folder?: string) {
  const composer = page.getByPlaceholder("輸入開發需求或接續指令…");
  const draft = device === "mobile" ? "再核對手機畫面的結果" : "下一步檢查歡迎訊息";
  const { metrics, capture, position, reveal, click, dispose } = observeControls(
    page,
    device,
    folder,
  );
  const open = async (fixture: ActivityFixture) => {
    const { coder, explorer, start, explorerResult, receipt, title, dispatched } = fixture;
    const row = page.locator(`[data-agent-open="${coder}"]`);
    const group = page.locator("[data-agent-group]").filter({ has: row });
    const toggle = group.locator("[data-agent-toggle]");
    const detail = page.locator(`dialog[data-agent-detail="${coder}"][open]`);
    const status = detail.locator("[data-agent-status]");
    const event = (seq: number) => detail.locator(`[data-agent-event="${seq}"]`);
    const messages = group.locator(`[data-agent-message="${coder}"]`);
    const handoff = messages.filter({ hasText: /實作者.*探索者.*摘要/ });
    const guidance = messages.filter({ hasText: /實作者.*1 則預排指引/ });
    const source = group.locator(`[data-agent-open="${explorer}"]`);
    await settle(guidance);
    assert.match(await source.innerText(), /測試與重現條件/);
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    await reveal(guidance);
    await reveal(handoff);
    await reveal(row);
    await capture("expanded");
    await click(row);
    await detail.waitFor();
    const clicksToDetail = metrics.clicks;
    const scrollsToDetail = metrics.scrolls;
    assert.equal(await status.innerText(), "執行中");
    const task = detail.locator("[data-agent-task]");
    await reveal(task);
    assert.equal(await task.innerText(), title);
    assert.match(await event(receipt).innerText(), /1 則指引已送達本輪/);
    const tool = async (seq: number, label: string) => {
      await settle(event(seq));
      await reveal(event(seq));
      const step = await event(seq).innerText();
      assert.ok(step.includes(label) && step.includes("apply_patch"));
      assert.equal(await status.innerText(), "執行中");
      assert.equal(
        await event(explorerResult).count(),
        0,
        "Another agent leaked into this timeline",
      );
    };
    await tool(start, "開始執行工具");
    await capture("working");
    return {
      tool,
      async complete(done: number, result: number) {
        await settle(event(result));
        await reveal(event(result));
        assert.match(await event(result).innerText(), /已回報結果/);
        assert.equal(await status.innerText(), "已完成");
        assert.match(await detail.locator("[data-agent-usage]").innerText(), /362 tokens/);
        const history = await detail
          .locator("[data-agent-event]")
          .evaluateAll((events) =>
            events.map((item) => Number(item.getAttribute("data-agent-event"))),
          );
        assert.deepEqual(history, [dispatched, receipt, start, done, result]);
        await capture("complete");
        const before = await position(row);
        await click(detail.locator("[data-agent-back]"));
        await detail.waitFor({ state: "hidden" });
        await row.and(page.locator(":focus")).waitFor();
        assert.match(await row.innerText(), /已完成/);
        const restored = await position(row);
        assert.ok(
          restored.readable && Math.abs(restored.top - before.top) <= 1,
          "Returning from an agent moved the transcript",
        );
        const clicksToReturn = metrics.clicks;
        const scrollsToReturn = metrics.scrolls;
        await click(toggle);
        await row.waitFor({ state: "hidden" });
        assert.equal(await toggle.getAttribute("aria-expanded"), "false");
        await capture("collapsed");
        const collapsed = metrics.clicks;
        await click(toggle);
        await settle(source);
        assert.equal(await toggle.getAttribute("aria-expanded"), "true");
        await click(source);
        const clicksFromCollapsed = metrics.clicks - collapsed;
        const sibling = page.locator(`dialog[data-agent-detail="${explorer}"][open]`);
        await sibling.locator(`[data-agent-event="${explorerResult}"]`).waitFor();
        assert.equal(await sibling.locator(`[data-agent-event="${result}"]`).count(), 0);
        await page.keyboard.press("Escape");
        await sibling.waitFor({ state: "hidden" });
        await source.and(page.locator(":focus")).waitFor();
        const url = new URL(page.url());
        const sameChat = url.pathname === "/orca" && url.searchParams.get("session") === sid;
        const sameDraft = (await composer.inputValue()) === draft;
        assert.ok(sameChat && sameDraft && (await position(composer)).readable);
        assert.equal(metrics.consoleErrors + metrics.pageErrors, 0);
        assert.ok(Number.isFinite(metrics.minTextPx) && metrics.minTextPx > 0);
        return {
          ...metrics,
          clicksToDetail,
          scrollsToDetail,
          clicksFromCollapsed,
          clicksToReturn,
          scrollsToReturn,
          timelineEvents: history.length,
          sameChat,
          sameDraft,
          restoredFocus: true,
          escapeReturned: true,
          liveTool: true,
          liveResult: true,
        };
      },
    };
  };
  return {
    prepare: () => composer.fill(draft),
    open,
    dispose,
  };
}

export async function measureAgentActivity(
  page: Page,
  phone: Page,
  store: EventStore,
  sid: string,
  folder?: string,
) {
  const profiles = [observe(page, "desktop", sid, folder), observe(phone, "mobile", sid, folder)];
  try {
    await Promise.all(profiles.map((p) => p.prepare()));
    const [task] = store.listTasks(sid);
    assert.ok(task);
    const parentRunId = store.getOrchestratorRunId(sid);
    const dispatch = (role: "explorer" | "coder", source?: string) => {
      const id = store.createAgentRun({ sessionId: sid, modelId: "synthetic", role, parentRunId });
      const payload = { role, taskId: task.id };
      const dispatched = store.appendEvent(
        sid,
        id,
        "SUBAGENT_DISPATCHED",
        source
          ? { ...payload, explorerRunIds: [source] }
          : { ...payload, focus: "tests and deterministic verification, lane=3" },
      ).seq;
      return {
        id,
        dispatched,
        finish() {
          store.finishAgentRun(id, {
            status: "completed",
            wallTimeMs: 1720,
            promptTokens: 320,
            completionTokens: 42,
          });
          return store.appendEvent(sid, id, "SUBAGENT_RESULT", { ...payload, ok: true }).seq;
        },
      };
    };
    const explorer = dispatch("explorer");
    const explorerResult = explorer.finish();
    const coder = dispatch("coder", explorer.id);
    const receipt = store.appendEvent(sid, coder.id, "WORKFLOW_RECEIPT", {
      role: "coder",
      taskId: task.id,
      attempt: task.attempt,
      ids: [randomUUID()],
    }).seq;
    const tool = { tool: "apply_patch" };
    const start = store.appendEvent(sid, coder.id, "PLUGIN_TOOL_STARTED", tool).seq;
    const activity = {
      coder: coder.id,
      explorer: explorer.id,
      dispatched: coder.dispatched,
      start,
      explorerResult,
      receipt,
      title: task.title,
    };
    const views = await Promise.all(profiles.map((p) => p.open(activity)));
    // Require an independent live tool update before a result event can trigger a refresh.
    const done = store.appendEvent(sid, coder.id, "PLUGIN_TOOL_SUCCEEDED", tool).seq;
    await Promise.all(views.map((view) => view.tool(done, "工具成功回傳")));
    const result = coder.finish();
    const [desktop, mobile] = await Promise.all(views.map((view) => view.complete(done, result)));
    return { desktop, mobile };
  } finally {
    for (const profile of profiles) profile.dispose();
  }
}
