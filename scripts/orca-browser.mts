// SPDX-License-Identifier: Apache-2.0
// Test the independently built renderer and the production SvelteKit handler with disposable state.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { readRenderer } from "../apps/chat-ui/src/lib/server/orca.ts";
import { createApp } from "../packages/server/src/http/app.ts";
import {
  FakeAgentModel,
  FakePlanningModel,
  fixtureWorkspace,
} from "../packages/server/tests/helpers.ts";
import { pairedWeb } from "../packages/server/tests/orca-web-host.ts";

const source = process.argv[2];
if (!source) throw new Error("Pass the directory of the pinned Orca Web release");
readRenderer(source);
process.env.NODE_ENV = "test";
const folder = process.argv.includes("--screenshots")
  ? resolve("data", "orca-browser", randomUUID())
  : undefined;
if (folder) await mkdir(folder, { recursive: true, mode: 0o700 });
const fixture = await fixtureWorkspace();
const model = createServer((req, res) => {
  req.resume();
  res.setHeader("content-type", "application/json");
  res.end(
    JSON.stringify({
      choices: [
        { message: { role: "assistant", content: "可以先調整歡迎訊息，再用測試確認結果。" } },
      ],
    }),
  );
});
async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback address");
  return "http://127.0.0.1:" + address.port;
}
let app: ReturnType<typeof createApp> | undefined;
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const shot = async (page: Page, name: string) => {
  if (folder)
    await page.screenshot({ path: resolve(folder, name + ".png"), animations: "disabled" });
};
try {
  const server = createApp(
    { ...fixture.settings, apiToken: randomUUID(), modelBaseUrl: (await listen(model)) + "/v1" },
    new FakePlanningModel(),
    new FakeAgentModel(),
  );
  app = server;
  await server.listen({ port: 0, host: "127.0.0.1" });
  await pairedWeb(server, source, async (pair) => {
    const page = await pair({ width: 1440, height: 900 }, "/");
    const press = async (name: string) => button(page, name).first().click();
    await page.getByPlaceholder("輸入訊息…").first().waitFor();
    console.log("paired");
    await shot(page, "empty");
    await press("新對話");
    await page.waitForURL("**/orca?session=*");
    const sid = new URL(page.url()).searchParams.get("session");
    assert.ok(sid);
    const composer = page.getByPlaceholder("輸入訊息…");
    await composer.fill("規劃新版歡迎訊息");
    await press("更多對話工具");
    await page.getByText("思考強度", { exact: true }).click();
    const effort = page.getByLabel("一般對話思考強度");
    await effort.selectOption("high");
    await page.getByText("下一次回覆 · 高").waitFor();
    assert.equal(server.services.controls.getState(sid).thinkingLevel, "high");
    assert.equal(await composer.inputValue(), "規劃新版歡迎訊息");
    await shot(page, "thinking");
    await page.keyboard.press("Escape");
    await press("送出");
    await page
      .getByText(/可以先調整歡迎訊息/)
      .first()
      .waitFor();
    const receipt = server.services.store
      .listEvents(sid)
      .find((e) => e.eventType === "CONTEXT_USAGE_PLANNED");
    assert.deepEqual(receipt?.payload.thinking, {
      level: "high",
      reasoningTokens: 1024,
      answerTokens: 2048,
    });
    console.log("chat");
    await shot(page, "chat");
    await press("專案管理");
    await page.getByRole("dialog").first().waitFor();
    await page.getByRole("button", { name: "關閉專案工作" }).waitFor();
    await button(page, "新增專案").waitFor();
    await shot(page, "projects");
    await press("關閉專案工作");
    await press("Agent 組裝圖");
    await page.getByRole("dialog").first().waitFor();
    await page.getByLabel("組裝角色").waitFor();
    await shot(page, "assembly");
    await press("關閉工作區設定");
    await press("轉為專案");
    await page.getByRole("dialog").first().waitFor();
    await press("已有儲存庫");
    await page.getByRole("checkbox", { name: /僅連結儲存庫/ }).check();
    await shot(page, "promote");
    await press("確認連結");
    await page.getByPlaceholder("輸入開發需求或接續指令…").fill("更新歡迎訊息，並驗證變更");
    await press("送出");
    await button(page, "核准計畫").first().waitFor();
    assert.equal(server.services.store.getSession(sid).workflowMode, "PLAN");
    await page.getByText("原始規劃訊息").waitFor();
    await shot(page, "plan");
    const archived = await server.services.engine.createSession("demo");
    await server.services.engine.generatePlan(archived.id, "Verify archived decisions");
    server.services.store.organizeConversation(
      archived.id,
      { action: "rename", title: "已封存範例" },
      "WEB",
    );
    server.services.store.organizeConversation(archived.id, { action: "archive" }, "WEB");
    const phone = await pair(
      { width: 390, height: 844 },
      "/orca?session=" + sid + "&view=workflow",
    );
    await phone
      .locator("aside.inspector")
      .getByText("Update hello.txt", { exact: false })
      .first()
      .waitFor();
    await shot(phone, "phone");
    console.log("paired phone");

    await button(phone, "對話側欄").click();
    const drawer = phone.getByRole("dialog", { name: "對話側欄" });
    await drawer.getByRole("button", { name: /待核准\s*2/ }).click();
    await drawer.getByText("已封存範例", { exact: true }).waitFor();
    await drawer.getByText("規劃新版歡迎訊息", { exact: true }).waitFor();
    await shot(phone, "pending");
    await press("核准計畫");
    await drawer.getByRole("button", { name: /待核准\s*1/ }).waitFor();
    await drawer.getByText("規劃新版歡迎訊息", { exact: true }).waitFor({ state: "detached" });
    await drawer.getByText("已封存範例", { exact: true }).waitFor();
    await button(phone, "收合側欄").click();
    assert.equal(server.services.store.getSession(archived.id).workflowMode, "PLAN");
    await press("工作樹終端");
    await press("檢查根目錄");
    await page
      .getByText(/個檔案 · .*個資料夾/)
      .first()
      .waitFor();
    await shot(page, "terminal");
    await press("關閉工作樹終端");
    await press("任務看板");
    await page.getByText("執行控制", { exact: true }).first().click();
    await press("執行任務");
    await page.getByText("步驟已完成", { exact: true }).first().waitFor({ timeout: 15000 });
    await press("程式碼變更");
    await page
      .locator("aside.inspector")
      .getByText("+scrapyard", { exact: false })
      .filter({ visible: true })
      .first()
      .waitFor();
    await shot(page, "changes");
    const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
    await draft.fill("尚未送出的測試草稿");
    await press("對話側欄");
    await press("對話側欄");
    await page.getByRole("link", { name: "切換至輕量聊天" }).click();
    await page.waitForURL("**/workspaces?session=*");
    assert.equal(await draft.inputValue(), "尚未送出的測試草稿");
    await press("工作區選單");
    await press("切換至 Orca 工作台");
    await page.waitForURL("**/orca?session=*");
    await page.waitForSelector("[data-orca-workbench]");
    assert.equal(await draft.inputValue(), "尚未送出的測試草稿");
    await page.getByPlaceholder("搜尋對話或專案").fill("demo");
    await page.getByRole("button", { name: "規劃新版歡迎訊息" }).first().waitFor();
    await press("切換明暗");
    await shot(page, "dark");

    await phone.reload();
    await phone.waitForSelector("[data-orca-workbench]");
    await button(phone, "對話側欄").click();
    await phone.getByPlaceholder("搜尋對話或專案").waitFor();
    await shot(phone, "phone-menu");
    await button(phone, "收合側欄").click();
    await phone
      .getByRole("button", { name: /程式碼變更/ })
      .last()
      .click();
    await phone
      .locator("aside.inspector")
      .getByText("+scrapyard", { exact: false })
      .filter({ visible: true })
      .first()
      .waitFor();
    await shot(phone, "phone-reload");
    assert.equal(new URL(phone.url()).searchParams.get("session"), sid);
    assert.equal(await readFile(fixture.repoPath + "/hello.txt", "utf8"), "hello\n");
    assert.equal(
      await readFile(server.services.store.getSession(sid).worktreePath + "/hello.txt", "utf8"),
      "hello\nscrapyard\n",
    );
    assert.equal(server.services.store.getSession(sid).workflowMode, "ACT");
  });

  console.log(
    "Verified pairing, chat promotion, assembly, approval, inspection, isolated edit, mobile diff and draft continuity.",
  );
  if (folder) console.log("Synthetic screenshots", folder);
} finally {
  model.closeAllConnections();
  model.close();
  await app?.close();
  await fixture.cleanup();
}
