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
  const { id } = await engine.createSession("demo");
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
    const ide = new ScrapyardRpcClient(
      endpoint,
      (url) =>
        new WebSocket(url, {
          headers: { authorization: "Bearer " + token },
        }) as unknown as RpcSocket,
    );
    await ide.connect();
    try {
      const attach = (role: string) =>
        ide.call("session.attach", { sessionId: id, view: "conversation", role, ide: "remote" });
      await attach("viewer");
      await expectStatus("遠端 IDE 檢視對話中");
      await ide.call("node.register", { sessionId: id, nodeId: randomUUID() });
      await attach("node");
      await expectStatus("遠端 IDE 已連接工作樹");
      const capture = async () => {
        for (const page of pages)
          await page.screenshot({
            path: resolve(folder, "ide-" + page.viewportSize()?.width + ".png"),
            animations: "disabled",
          });
      };
      await capture();
      await phone.setViewportSize({ width: 320, height: 568 });
      await expectStatus("遠端 IDE 已連接工作樹");
      await capture();
    } finally {
      ide.close();
    }
    await expectStatus("IDE 未連接");
    assert.equal(engine.getSession(id).status, "WAITING_APPROVAL");
    assert.equal(server.services.store.listConversations().length, 1);
  });
  console.log(
    "Two paired profiles, three widths, IDE links, viewer, node, disconnect, unchanged approval passed",
    folder,
  );
} finally {
  await server.close();
  await fx.cleanup();
}
