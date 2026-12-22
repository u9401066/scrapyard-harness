// SPDX-License-Identifier: Apache-2.0
// Only for a new loopback Harness using a disposable database.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright";
import type { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";

type Pair = (viewport: { width: number; height: number }, path: string) => Promise<Page>;

export async function pairedWeb(
  server: ReturnType<typeof createApp>,
  source: string,
  run: (pair: Pair) => Promise<void>,
) {
  const address = server.server.address();
  assert.ok(address && typeof address !== "string" && address.address === "127.0.0.1");
  process.env.SCRAPYARD_URL = "http://127.0.0.1:" + address.port;
  process.env.SCRAPYARD_ORCA_WEB_DIR = resolve(source);
  const browser = await chromium.launch({ headless: true });
  let handler: RequestListener | undefined;
  const web = createServer((req, res) => handler?.(req, res));
  try {
    web.listen(0, "127.0.0.1");
    await once(web, "listening");
    const bind = web.address();
    assert.ok(bind && typeof bind !== "string");
    const origin = "http://127.0.0.1:" + bind.port;
    process.env.ORIGIN = origin;
    handler = (await import(pathToFileURL(resolve("apps/chat-ui/build/handler.js")).href)).handler;
    let errors = 0;
    await run(async (viewport, path) => {
      const page = await browser.newPage({ viewport, locale: "zh-TW" });
      page.setDefaultTimeout(12000);
      page.on("pageerror", () => errors++);
      page.on("console", (message) => {
        if (message.type() === "error") errors++;
      });
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === origin || ["blob:", "data:"].includes(url.protocol)) {
          await route.continue();
          return;
        }
        errors++;
        await route.abort();
      });
      const target = new URL(path, origin);
      assert.equal(target.origin, origin);
      await page.goto(target.href);
      const code = await page
        .locator("strong")
        .filter({ hasText: /^[0-9A-F]{10}$/ })
        .innerText();
      assert.equal(new URL(page.url()).origin, origin);
      WebAccess.approve(server.services.store.database, code);
      await page.waitForURL("**/orca*");
      await page.locator("[data-orca-workbench]").waitFor();
      return page;
    });
    assert.equal(errors, 0, "Unexpected browser or console errors");
  } finally {
    await browser.close();
    web.closeAllConnections();
    web.close();
  }
}
