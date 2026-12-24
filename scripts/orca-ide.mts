// SPDX-License-Identifier: Apache-2.0
// Exercise the published renderer and the actual IDE wire protocol in a disposable workspace.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { type RpcSocket, ScrapyardRpcClient } from "@scrapyard/client";
import { WebSocket } from "ws";
import { readRenderer } from "../apps/chat-ui/src/lib/server/orca.ts";
import { createApp } from "../packages/server/src/http/app.ts";
import {
  createPlan,
  FakePlanningModel,
  fixtureWorkspace,
} from "../packages/server/tests/helpers.ts";
import { pairedWeb } from "../packages/server/tests/orca-web-host.ts";

const renderer = process.argv[2];
assert.ok(renderer, "Pass the verified Orca Web release directory");
readRenderer(renderer);
process.env.NODE_ENV = "test";
const output = resolve("data", "exports");
await mkdir(output, { recursive: true });
const folder = await mkdtemp(resolve(output, "ide-presence-"));
const fx = await fixtureWorkspace();
const token = randomUUID();
const server = createApp({ ...fx.settings, apiToken: token }, new FakePlanningModel());
try {
  const url = await server.listen({ host: "127.0.0.1", port: 0 });
  const endpoint = url.replace("http:", "ws:") + "/v1/ws";
  process.env.SCRAPYARD_IDE_URL = endpoint;
  const { engine } = server.services;
  const { id, worktreePath } = await engine.createSession("demo");
  await engine.submitPlan(id, createPlan("驗證工作區的歡迎訊息"));
  await pairedWeb(server, renderer, async (pair) => {
    const desktop = await pair({ width: 1440, height: 900 }, "/orca?session=" + id);
    const phone = await pair({ width: 390, height: 844 }, "/orca?session=" + id);
    const pages = [desktop, phone];
    const expectStatus = async (text: string) => {
      for (const page of pages) {
        await page.getByText(text, { exact: true }).waitFor();
        assert.ok(
          await page.locator("html").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        );
      }
    };
    await expectStatus("IDE 未連接");
    for (const page of pages) {
      for (const [name, scheme] of [
        ["在 VS Code 接續", "vscode:"],
        ["在 Insiders 接續", "vscode-insiders:"],
      ] as const) {
        const href = await page.getByRole("link", { name, exact: true }).getAttribute("href");
        assert.ok(href);
        const link = new URL(href);
        assert.equal(link.protocol, scheme);
        assert.equal(link.host, "scrapyard.scrapyard-vscode-client");
        assert.equal(link.pathname, "/conversation");
        assert.equal(link.searchParams.size, 2);
        assert.equal(link.searchParams.get("session"), id);
        assert.equal(link.searchParams.get("server"), endpoint);
        assert.equal(link.hash + link.username + link.password, "");
      }
    }
    const client = () =>
      new ScrapyardRpcClient(
        endpoint,
        (url) =>
          new WebSocket(url, {
            headers: { authorization: "Bearer " + token },
          }) as unknown as RpcSocket,
      );
    const observer = client();
    const ide = client(),
      local = client();
    await ide.connect();
    try {
      const attach = (role: string) =>
        ide.call("session.attach", { sessionId: id, view: "conversation", role, ide: "remote" });
      await attach("viewer");
      await expectStatus("遠端 IDE 檢視對話中");
      const routed: string[] = [];
      const register = async (node: ScrapyardRpcClient, language: string) => {
        node.registerMethod("node.ide_query", async (args) => {
          assert.deepEqual(args, { operation: "getDiagnostics", language });
          routed.push(language);
          return {
            operation: "getDiagnostics",
            diagnostics: [
              { uri: "file:///example", diagnostics: [{ severity: 1, message: "internal-only" }] },
            ],
          };
        });
        await node.call("node.register", {
          sessionId: id,
          worktreePath,
          nodeId: randomUUID(),
          profile: { languages: [language], tools: ["diagnostics", "navigation", "patch"] },
        });
      };
      await register(ide, "python");
      await attach("node");
      await expectStatus("遠端 IDE 已連接工作樹");
      await local.connect();
      await register(local, "typescript");
      await local.call("session.attach", {
        sessionId: id,
        view: "conversation",
        ide: "local",
        role: "node",
      });
      const panel = (page: typeof desktop) => page.getByRole("region", { name: "IDE 節點與診斷" });
      for (const page of pages) {
        await page
          .getByText(/本機與遠端 · 2 個 IDE 節點/)
          .first()
          .waitFor();
        await page.getByRole("button", { name: "IDE 節點與診斷" }).click();
        await panel(page).getByRole("list").getByText("python", { exact: true }).waitFor();
      }
      const diagnose = async (page: typeof desktop, language: string) => {
        const region = panel(page);
        await region.getByRole("combobox", { name: "語言" }).selectOption(language);
        await region.getByRole("button", { name: "執行診斷" }).click();
        const summary = region.getByRole("status");
        await summary.waitFor({ timeout: 5000 });
        assert.match(
          (await summary.innerText()).replace(/\s+/g, " "),
          /診斷摘要 .*1 個檔案 .*0 個錯誤 .*1 個警告/,
        );
        assert.doesNotMatch(await region.innerText(), /internal-only|file:/);
      };
      await diagnose(phone, "python");
      await panel(desktop).getByRole("combobox", { name: "診斷節點" }).selectOption({ index: 2 });
      await diagnose(desktop, "typescript");
      assert.deepEqual(routed, ["python", "typescript"]);
      const capture = async () => {
        for (const page of pages) {
          assert.ok(
            await page.locator("html").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          );
          assert.ok(await panel(page).evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
        }
        for (const page of pages)
          await page.screenshot({
            path: resolve(folder, "ide-" + page.viewportSize()?.width + ".png"),
            animations: "disabled",
          });
      };
      await capture();
      await phone.setViewportSize({ width: 320, height: 568 });
      await panel(phone).getByRole("list").getByText("typescript", { exact: true }).waitFor();
      await capture();
      const other = await engine.createSession("demo");
      await engine.submitPlan(other.id, createPlan("檢查範例專案的測試結果"));
      await observer.connect();
      await observer.call("session.attach", {
        sessionId: other.id,
        view: "conversation",
        role: "viewer",
        ide: "local",
      });
      for (const page of pages) {
        await page.reload();
        const entry = page.getByRole("button", { name: "IDE 節點中心", exact: true });
        await entry.click();
        const dialog = page.getByRole("dialog", { name: "IDE 節點中心" });
        await dialog.getByText(/2 個對話 .*2 個工作樹節點/).waitFor({ timeout: 7000 });
        const open = dialog.getByRole("button", { name: /開啟對話 · / });
        assert.equal(await open.count(), 2);
        for (const width of page === phone ? [390, 320] : [1440]) {
          if (page === phone)
            await phone.setViewportSize(
              width === 390 ? { width: 390, height: 844 } : { width: 320, height: 568 },
            );
          assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
          await page.screenshot({
            path: resolve(folder, "fleet-" + width + ".png"),
            animations: "disabled",
          });
        }
        const search = dialog.getByRole("searchbox");
        await search.fill("python");
        assert.equal(await open.count(), 1);
        await search.fill("");
        await dialog.getByRole("combobox", { name: "節點狀態" }).selectOption("watch");
        assert.equal(await open.count(), 1);
        if (page === phone) {
          await open.click();
          await page.getByText("本機 IDE 檢視對話中", { exact: true }).waitFor({ timeout: 5000 });
          assert.doesNotMatch(await panel(page).innerText(), /診斷摘要|python/);
          await entry.click();
          await search.fill("python");
          await open.click();
        } else {
          await page.keyboard.press("Escape");
          await page.getByRole("button", { name: "IDE 節點與診斷" }).click();
          await panel(page).getByRole("combobox", { name: "診斷節點" }).selectOption({ index: 2 });
        }
        await panel(page)
          .getByRole("list")
          .getByText("python", { exact: true })
          .waitFor({ timeout: 5000 });
      }
      assert.deepEqual(routed, ["python", "typescript"]);
      assert.equal(engine.getSession(other.id).status, "WAITING_APPROVAL");
      local.close();
      await expectStatus("遠端 IDE 已連接工作樹");
      await panel(desktop)
        .getByText(/指定節點已離線/)
        .waitFor({ timeout: 5000 });
    } finally {
      observer.close();
      local.close();
      ide.close();
    }
    await expectStatus("IDE 未連接");
    assert.equal(engine.getSession(id).status, "WAITING_APPROVAL");
    assert.equal(server.services.store.listConversations().length, 2);
  });
  console.log(
    "Two paired profiles, three widths, IDE links, viewer, fleet switch, two nodes, auto and pinned checks, disconnect, unchanged approval passed",
    folder,
  );
} finally {
  await server.close();
  await fx.cleanup();
}
