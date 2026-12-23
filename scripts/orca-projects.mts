// SPDX-License-Identifier: Apache-2.0
// Exercise the published renderer against the isolated loopback host. The
// remote names below are local Git metadata only. Never fetch, clone or push.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { execa } from "execa";
import type { Page } from "playwright";
import type { createApp } from "../packages/server/src/http/app.ts";
import type { pairedWeb } from "../packages/server/tests/orca-web-host.ts";

type Pair = Parameters<Parameters<typeof pairedWeb>[2]>[0];
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });
const member = (page: Page, name: string) => page.getByRole("checkbox", { name, exact: true });
const title = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });
const desktop = { width: 1440, height: 900 };
const mobile = { width: 390, height: 844 };
async function capture(page: Page, folder: string, label: string, save: string) {
  const target = button(page, save);
  await target.evaluate((el) => el.ownerDocument.fonts.ready);
  await target.waitFor();
  const result = await target.evaluate((el) => {
    const box = el.getBoundingClientRect(),
      dialog = el.closest("dialog,[role=dialog]");
    if (!dialog) throw Error("Missing project dialog");
    const { documentElement: root } = el.ownerDocument;
    const { clientWidth: innerWidth, clientHeight: innerHeight } = root;
    const overflow = Math.max(
      0,
      ...[
        root,
        dialog,
        ...Array.from(dialog.querySelectorAll("nav,footer,.editor,.repository")),
      ].map((el) => el.scrollWidth - el.clientWidth),
    );
    return {
      width: innerWidth,
      height: innerHeight,
      overflow,
      saveInView:
        box.bottom <= innerHeight && box.right <= innerWidth && box.left >= 0 && box.top >= 0,
      buttonHeight: Math.round(box.height),
    };
  });
  await page.screenshot({
    path: resolve(folder, "project-" + label + ".png"),
    animations: "disabled",
  });
  assert.ok(result.overflow <= 1, "Horizontal overflow in " + label + ": " + result.overflow);
  assert.ok(result.saveInView, "Primary action out of view in " + label);
  return result;
}
export async function measureProjects(
  server: ReturnType<typeof createApp>,
  root: string,
  pair: Pair,
  folder: string,
) {
  const { store, engine, projectSources } = server.services;
  for (const [name, remote] of [
    ["storefront-web", "https://github.com/fixtures/storefront-web.git"],
    ["checkout-api", "git@gitlab.com:fixtures/tools/checkout-api.git"],
    ["design-kit", ""],
  ] as const) {
    await projectSources.run({ action: "demo", name, approved: true }, "synthetic");
    const cwd = resolve(root, name);
    const git = (...args: string[]) => execa("git", args, { cwd });
    if (remote) {
      await git("remote", "add", "origin", remote);
      await git("update-ref", "refs/remotes/origin/main", "HEAD");
      await git("branch", "--set-upstream-to", "origin/main", "main");
    }
    if (name === "checkout-api")
      await writeFile(resolve(cwd, "checkout.txt"), "synthetic change\n");
    if (!remote) await git("switch", "-c", "dev");
  }
  // Restoring a prior conversation used to replace the project URL on boot.
  if (!store.listConversations().length) await engine.createSession();
  const page = await pair(desktop, "/orca?view=projects");
  await field(page, "專案名稱").waitFor();
  assert.equal(new URL(page.url()).search, "?view=projects");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await page.locator("html.dark").waitFor();
  const project = field(page, "專案名稱");
  await project.fill("開發工具");
  await member(page, "demo").check();
  await button(page, "建立專案").click();
  await button(page, "編輯專案").waitFor();
  await button(page, "新增專案").click();
  await project.fill("商店平台");
  const filter = page.getByRole("combobox", { name: "篩選儲存庫來源" });
  const search = page.getByRole("searchbox", { name: "搜尋儲存庫" });
  const choices = ["storefront-web", "checkout-api", "design-kit"];
  for (const [index, provider] of ["github", "gitlab", "local"].entries()) {
    await filter.selectOption(provider);
    const id = choices[index]!;
    await search.fill(id.slice(0, 4));
    assert.equal(await page.locator("[data-project-repo]").count(), 1);
    await member(page, id).check();
    await search.fill("");
  }
  await filter.selectOption("all");
  for (const id of choices) assert.ok(await member(page, id).isChecked());
  await filter.blur();
  await page.mouse.move(0, 0);
  const layouts = [await capture(page, folder, "desktop", "建立專案")];
  for (const size of [mobile, { width: 320, height: 568 }]) {
    await page.setViewportSize(size);
    layouts.push(await capture(page, folder, "mobile-" + size.width, "建立專案"));
  }
  await page.setViewportSize(desktop);
  await button(page, "建立專案").click();
  await title(page, "商店平台").waitFor();
  const row = store.database
    .prepare("SELECT id,members FROM work_projects WHERE name=?")
    .get("商店平台");
  assert.ok(row && typeof row.members === "string" && typeof row.id === "string");
  assert.deepEqual(JSON.parse(row.members), choices);
  assert.equal(new URL(page.url()).search, "?view=projects&project=" + row.id);
  const phone = await pair(mobile, "/orca?view=projects&project=" + row.id);
  await title(phone, "商店平台").waitFor();
  assert.equal(new URL(phone.url()).search, "?view=projects&project=" + row.id);
  await phone.reload();
  await title(phone, "商店平台").waitFor();
  await button(phone, "編輯專案").click();
  assert.equal(await field(phone, "專案名稱").inputValue(), "商店平台");
  for (const id of choices) assert.ok(await member(phone, id).isChecked());
  await field(phone, "專案名稱").fill("結帳服務");
  await button(phone, "儲存變更").click();
  await title(phone, "結帳服務").waitFor();
  await button(page, "重新讀取專案工作").click();
  await title(page, "結帳服務").waitFor();
  await button(phone, "關閉專案工作").click();
  await phone.waitForURL(
    (url) => !url.searchParams.has("project") && !url.searchParams.has("view"),
  );
  await phone.close();
  const { id: sid } = await engine.createSession();
  const run = store.getOrchestratorRunId(sid);
  store.appendEvent(sid, run, "SESSION_CHAT", { role: "user", content: "不要寫入這段原始對話" });
  store.appendEvent(sid, run, "SESSION_CHAT", { role: "assistant", content: "未採用的替代方案" });
  await page.goto(new URL("/orca?view=promote&session=" + sid, page.url()).href);
  await button(page, "從零建立").click();
  await field(page, "新專案名稱").fill("跨庫結帳");
  await field(page, "儲存庫名稱").fill("payment-bridge");
  await field(page, "工作目標").fill("統一結帳流程");
  await field(page, "驗收條件").fill("兩種付款方式都能完成");
  await page.getByText(/協作儲存庫 · 已選/).click();
  await member(page, "加入 checkout-api").check();
  await member(page, "加入 design-kit").check();
  await member(page, "checkout-api 獨立規劃").check();
  const brief = page.getByRole("checkbox", { name: /README/ });
  assert.ok(!(await brief.isChecked()));
  await brief.check();
  const preview = await page.getByLabel("README.md 預覽").textContent();
  assert.ok(
    preview && preview.includes("兩種付款方式都能完成") && !/原始對話|替代方案/.test(preview),
  );
  await page.getByText(/協作儲存庫 · 已選/).click();
  await page.getByLabel("README.md 預覽").scrollIntoViewIfNeeded();
  layouts.push(await capture(page, folder, "promote", "確認轉為專案"));
  await button(page, "確認轉為專案").click();
  await button(page, "查看已加入的專案").click();
  await title(page, "跨庫結帳").waitFor();
  const session = store.getSession(sid);
  assert.equal(
    (await readFile(resolve(session.worktreePath, "README.md"), "utf8")).trim(),
    preview.trim(),
  );
  const members = store.database
    .prepare(
      "SELECT m.repo_id AS repo, r.repo_id IS NOT NULL AS ref FROM work_items i JOIN work_members m ON i.id=m.item_id LEFT JOIN work_references r ON r.item_id=i.id AND r.repo_id=m.repo_id WHERE i.objective=? ORDER BY m.repo_id",
    )
    .all("統一結帳流程");
  assert.deepEqual(
    members.map((m) => [m.repo, m.ref]),
    [
      ["checkout-api", 0],
      ["design-kit", 1],
      ["payment-bridge", 0],
    ],
  );
  await page.close();
  return {
    layouts,
    pairedProfiles: 2,
    sourceFilters: 3,
    retainedChoices: choices.length,
    reviewedBrief: true,
    referenceOnly: 1,
  };
}
