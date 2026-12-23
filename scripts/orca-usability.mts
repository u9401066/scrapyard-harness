// SPDX-License-Identifier: Apache-2.0
// Synthetic chat → latest Glimmer tool and verifier → same draft. No page text, URLs or IDs in JSON.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { ConsoleMessage, Locator, Page } from "playwright";

// Playwright visibility alone also accepts offscreen content in a nested scrolling panel.
async function readable(target: Locator, centerOnly = false) {
  if (!(await target.isVisible())) return false;
  return target.evaluate((element, center) => {
    const box = element.getBoundingClientRect();
    const x = (box.left + box.right) / 2;
    const root = element.getRootNode();
    return (
      box.left >= 0 &&
      box.right <= element.ownerDocument.documentElement.clientWidth &&
      (center ? [(box.top + box.bottom) / 2] : [box.top + 1, box.bottom - 1]).every((y) =>
        element.contains(root.elementFromPoint(x, y)),
      )
    );
  }, centerOnly);
}

export async function measureGlimmer(
  page: Page,
  sid: string,
  device: "desktop" | "mobile" | "compact",
  folder: string,
  baseline: boolean,
) {
  const steps: string[] = [];
  let clicks = 0;
  let scrolls = 0;
  let scrolledPx = 0;
  let overflowPx = 0;
  let pageErrors = 0;
  let consoleErrors = 0;
  let warnings = 0;
  const onError = () => pageErrors++;
  const onLog = (message: ConsoleMessage) => {
    if (message.type() === "error") consoleErrors++;
    if (message.type() === "warning") warnings++;
  };
  page.on("pageerror", onError);
  page.on("console", onLog);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
  const screenshot = async (step: string) => {
    await page.screenshot({
      path: resolve(folder, `${device}-${step}.png`),
      animations: "disabled",
    });
    const extra = await page
      .locator("html,dialog[open],details.improvement[open]")
      .evaluateAll((elements) =>
        Math.max(...elements.map((el) => el.scrollWidth - el.clientWidth)),
      );
    overflowPx = Math.max(overflowPx, extra);
    assert.equal(await page.locator("vite-error-overlay").count(), 0);
  };
  const click = async (target: Locator, name: string) => {
    await target.waitFor();
    assert.ok(await readable(target, true), `Control outside viewport: ${name}`);
    await target.click();
    clicks++;
    steps.push(name);
  };

  const composer = page.getByPlaceholder("輸入訊息…");
  const draft = "確認歡迎訊息與驗收結果";
  const inChat = () => {
    const url = new URL(page.url());
    return url.pathname === "/orca" && url.searchParams.get("session") === sid;
  };
  await page
    .getByText(/可以先調整歡迎訊息/)
    .first()
    .waitFor();
  await composer.fill(draft);
  await composer.evaluate((el) => el.ownerDocument.fonts.ready);
  assert.ok(inChat() && (await readable(composer)));
  const direct = button("開啟 Glimmer 進度");
  if (!baseline) await direct.waitFor();
  await screenshot("start");
  let sendGapPx = null;
  if (!baseline) {
    const entry = await direct.boundingBox();
    const send = await button("送出").boundingBox();
    assert.ok(entry && send);
    sendGapPx = send.x - (entry.x + entry.width);
    assert.ok(sendGapPx >= 0, `Glimmer overlaps Send by ${-sendGapPx}px`);
    await click(direct, "direct");
  } else {
    assert.ok(!(await direct.isVisible()));
    if (!(await readable(button("收件匣"), true))) await click(button("對話側欄"), "sidebar");
    await click(button("收件匣"), "inbox");
    await click(page.getByLabel("Glimmer 自主改進進度"), "progress");
  }
  const clicksToProgress = clicks;
  const latest = page.locator("details.improvement[open] details.trial").first();
  await latest.waitFor();
  await screenshot("overview");
  const tool = latest.getByText(/coder\.apply_patch/).first();
  const verifier = latest.getByText(/verifier · 提交結果/).first();
  const eventsVisible = async () => (await readable(tool)) && (await readable(verifier));
  const scrollUntil = async (visible: () => Promise<boolean>) => {
    const list = page.locator("dialog[open] .list");
    while (!(await visible()) && scrolls < 5) {
      const before = await list.evaluate((el) => el.scrollTop);
      const box = await list.boundingBox();
      assert.ok(box);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 120);
      await list.evaluate(async (el, last) => {
        for (let i = 0; i < 30 && el.scrollTop === last; i++) {
          await new Promise((resolve) =>
            el.ownerDocument.defaultView.requestAnimationFrame(resolve),
          );
        }
        if (el.scrollTop === last) throw new Error("Wheel input did not scroll progress list");
      }, before);
      scrolledPx += (await list.evaluate((el) => el.scrollTop)) - before;
      scrolls++;
      steps.push("wheel");
    }
  };
  const eventsAtOpen = await eventsVisible();
  if (!(await latest.evaluate((el) => el.hasAttribute("open")))) {
    await scrollUntil(() => readable(latest.locator("summary"), true));
    await click(latest.locator("summary"), "latest");
  }
  await tool.waitFor();
  await verifier.waitFor();
  const eventsAfterExpansion = await eventsVisible();
  await scrollUntil(eventsVisible);
  assert.ok(await eventsVisible());
  const clicksToEvents = clicks;
  await screenshot("events");
  await click(button("關閉收件匣"), "close");
  await page.locator("dialog[open]").waitFor({ state: "hidden" });
  if (!(await readable(composer))) await click(button("收合側欄"), "close-sidebar");
  const sameChat = inChat();
  const sameDraft = (await composer.inputValue()) === draft;
  await screenshot("return");
  page.off("pageerror", onError);
  page.off("console", onLog);
  assert.ok(sameChat && sameDraft && (await readable(composer)));
  assert.ok(overflowPx <= 1);
  if (!baseline) {
    assert.equal(clicksToEvents, 1);
    assert.ok(eventsAtOpen);
    assert.equal(scrolls, 0);
    assert.equal(clicks, 2);
  }
  assert.equal(pageErrors + consoleErrors, 0);
  await composer.fill("");
  return {
    viewport: page.viewportSize(),
    steps,
    clicksToProgress,
    clicksToEvents,
    clicksToResume: clicks,
    eventsAtOpen,
    eventsAfterExpansion,
    scrolls,
    scrolledPx,
    sendGapPx,
    overflowPx,
    sameChat,
    sameDraft,
    pageErrors,
    consoleErrors,
    warnings,
  };
}
