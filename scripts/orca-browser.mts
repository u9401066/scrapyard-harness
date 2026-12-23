// SPDX-License-Identifier: Apache-2.0
// Test the independently built renderer and the production SvelteKit handler with disposable state.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { orcaRelease, readRenderer } from "../apps/chat-ui/src/lib/server/orca.ts";
import { createApp } from "../packages/server/src/http/app.ts";
import {
  FakeAgentModel,
  FakePlanningModel,
  fixtureWorkspace,
} from "../packages/server/tests/helpers.ts";
import { pairedWeb } from "../packages/server/tests/orca-web-host.ts";
import { measureAgentActivity } from "./orca-agent-activity.mts";
import { measureProjects } from "./orca-projects.mts";
import { measureGlimmer, measureInbox } from "./orca-usability.mts";

const source = process.argv[2];
if (!source) throw new Error("Pass the directory of the pinned Orca Web release");
readRenderer(source);
process.env.NODE_ENV = "test";
const baseline = process.argv.includes("--measure-baseline");
const projectOnly = process.argv.includes("--measure-projects");
const measuring = projectOnly || baseline || process.argv.includes("--measure");
const folder = measuring
  ? await mkdtemp(resolve(tmpdir(), "scrapyard-orca-measure-"))
  : process.argv.includes("--screenshots")
    ? resolve("data", "orca-browser", randomUUID())
    : undefined;
if (folder) await mkdir(folder, { recursive: true, mode: 0o700 });
if (measuring) console.log("Synthetic measurement directory", folder);
const fixture = await fixtureWorkspace();
const modelRequests: string[] = [];
const model = createServer((req, res) => {
  req.resume();
  modelRequests.push(`${req.method} ${req.url}`);
  res.setHeader("content-type", "application/json");
  if (req.method === "GET" && req.url === "/v1/models") {
    res.end(JSON.stringify({ data: [{ id: fixture.settings.modelName }] }));
    return;
  }
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404).end();
    return;
  }
  res.end(
    JSON.stringify({
      model: fixture.settings.modelName,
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
  const improvementDir = resolve(fixture.root, "worker");
  const started = Date.now();
  await mkdir(resolve(improvementDir, "runs"), { recursive: true });
  const workerReceipt = resolve(improvementDir, "runs", started + ".json");
  const progress = {
    lane: "ds1214",
    started,
    kind: "draft",
    area: "editing",
    stage: "verifier",
    status: "running",
    taskStatus: "IN_PROGRESS",
    requests: 3,
    tokens: 1932,
    cache: 528,
    ms: 3160,
    toolErrors: 0,
    truncated: 0,
    roles: ["coder", "coder", "verifier"],
    tools: ["coder.filesystem.read_file", "coder.apply_patch"],
    turns: [
      {
        role: "coder",
        phase: "tool",
        tokens: 950,
        ms: 1420,
        tools: ["coder.filesystem.read_file"],
      },
      { role: "coder", phase: "tool", tokens: 982, ms: 1740, tools: ["coder.apply_patch"] },
      { role: "verifier", phase: "request", tokens: 0, ms: 0, tools: [] },
    ],
    notes: "private-synthetic-note",
  };
  await writeFile(workerReceipt, JSON.stringify(progress));
  const summary = {
    state: "running",
    lanes: [
      { lane: "glimmer", state: "daily-cap", remaining: 0, checked: started },
      { lane: "inkling", state: "discovery-backoff", remaining: 31, checked: started },
      { lane: "ds1214", state: "running", remaining: 35, checked: started },
    ],
    total: 12,
    proposalCount: 3,
    controlRuns: 1,
    checked: started,
    directions: [{ area: "editing", proposals: 3, readyForTests: 1, verified: 0 }],
  };
  const statusFile = resolve(improvementDir, "status.json");
  await writeFile(statusFile, JSON.stringify(summary));
  const server = createApp(
    {
      ...fixture.settings,
      improvementDir,
      apiToken: randomUUID(),
      modelBaseUrl: (await listen(model)) + "/v1",
    },
    new FakePlanningModel(),
    new FakeAgentModel(),
  );
  app = server;
  await server.listen({ port: 0, host: "127.0.0.1" });
  await pairedWeb(server, source, async (pair) => {
    const projects = async () => {
      if (!folder) throw Error("Missing measurement directory");
      const count = () => modelRequests.filter((r) => r.startsWith("POST ")).length;
      const before = count();
      const result = await measureProjects(server, fixture.settings.repositoryRoot, pair, folder);
      assert.equal(count(), before);
      await writeFile(
        resolve(folder, "projects.json"),
        JSON.stringify({ ...result, modelCalls: count() - before }, null, 2) + "\n",
      );
      console.log("Verified mixed sources, mobile project links, same chat and reviewed README");
    };
    if (projectOnly) return projects();
    const page = await pair({ width: 1440, height: 900 }, "/");
    const observer = await pair({ width: 390, height: 844 }, "/orca?view=glimmer");
    // Pairing must preserve the requested view, including on an empty installation.
    const panel = (tab: Page) => tab.locator("details.improvement[open]");
    await panel(observer).waitFor();
    await button(page, "收件匣").first().click();
    await page.getByLabel("Glimmer 自主改進進度").click();
    for (const tab of [page, observer]) {
      const latest = panel(tab).getByText("程式編輯 · 候選修改").first();
      await latest.waitFor();
      if (baseline) {
        await panel(tab).getByText("DS1214", { exact: true }).first().waitFor();
        assert.ok((await panel(tab).innerText()).includes("Glimmer / Inkling / DS1214"));
        await latest.click();
      } else {
        const toggle = panel(tab).getByText("模型狀態", { exact: true });
        await toggle.click();
        const workers = panel(tab).getByRole("group", { name: "模型派工狀態" });
        for (const name of ["Glimmer", "Inkling", "DS1214"])
          await workers.getByText(name, { exact: true }).waitFor();
        await panel(tab)
          .getByRole("button", { name: /返回主題/ })
          .click();
        await workers.waitFor({ state: "hidden" });
      }
      await panel(tab)
        .getByText(/verifier · 等待模型/)
        .waitFor();
      assert.ok(!(await panel(tab).innerText()).includes("private-synthetic-note"));
      assert.ok(await panel(tab).evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      assert.equal(await tab.locator("vite-error-overlay").count(), 0);
    }
    await shot(page, "glimmer-desktop");
    const done = {
      ...progress,
      ended: Date.now(),
      status: "draft",
      stage: "grade",
      taskStatus: "DONE",
      tokens: 2893,
      ms: 4500,
      turns: [
        ...progress.turns.slice(0, 2),
        { role: "verifier", phase: "final", ms: 1340, tokens: 961, tools: [] },
      ],
      grade: { syntax: true, pinnedBoundary: true, onlyNamedBody: true, behaviorTested: false },
    };
    await writeFile(workerReceipt + ".tmp", JSON.stringify(done));
    await rename(workerReceipt + ".tmp", workerReceipt);
    await writeFile(
      statusFile + ".tmp",
      JSON.stringify({
        ...summary,
        state: "draft",
        lanes: summary.lanes.map((s) =>
          s.lane === "ds1214" ? { ...s, state: "queued", checked: done.ended } : s,
        ),
        checked: done.ended,
        pending: { kind: "discovery" },
      }),
    );
    await rename(statusFile + ".tmp", statusFile);
    for (const tab of [page, observer]) {
      await panel(tab)
        .getByText(/行為測試未執行/)
        .waitFor();
      await panel(tab)
        .getByText(/verifier · 提交結果/)
        .waitFor();
      assert.ok(await panel(tab).evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    }
    await shot(observer, "glimmer-mobile");
    await observer.close();
    await button(page, "關閉收件匣").click();
    assert.equal(server.services.store.listConversations().length, 0);
    console.log("Verified paired Glimmer deep link and SSE delivery on both viewports");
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
    const beforeSend = modelRequests.length;
    await press("送出");
    await page
      .getByText(/可以先調整歡迎訊息/)
      .first()
      .waitFor();
    assert.deepEqual(modelRequests.slice(beforeSend), [
      "GET /v1/models",
      "POST /v1/chat/completions",
    ]);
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
    if (measuring && folder) {
      const desktop = await measureGlimmer(page, sid, "desktop", folder, baseline);
      const handset = await pair({ width: 390, height: 844 }, `/orca?session=${sid}`);
      const mobile = await measureGlimmer(handset, sid, "mobile", folder, baseline);
      await handset.setViewportSize({ width: 320, height: 568 });
      const compact = await measureGlimmer(handset, sid, "compact", folder, baseline);
      await handset.close();
      await writeFile(
        resolve(folder, "usability.json"),
        `${JSON.stringify({ renderer: orcaRelease.tag, baseline, desktop, mobile, compact }, null, 2)}\n`,
      );
    }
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
    if (measuring && folder && !baseline) {
      // Reuse the two paired clients. Switch the disposable feed to four distinct
      // problems, including two independently generated variants of one proposal.
      const now = Date.now();
      const proposals = [
        ["client", 1, "codeCaption", "caption-crlf", "a", 18, "ds1214"],
        ["planning", 0, "planInputWindow", "nonfinite-limit", "b", 32, "glimmer"],
        ["memory", 2, "finding", "identifier-failure", "c", 46, "inkling"],
      ] as const;
      const topics = proposals.map(([area, slot, , topic, digit, minutes]) => ({
        id: `draft-${digit.repeat(24)}`,
        area,
        slot,
        base: digit.repeat(64),
        ideaHash: digit.repeat(64),
        started: now - minutes * 60_000,
        mode: "fix",
        topic,
      }));
      const revision = "e".repeat(40);
      const discovery = {
        revision,
        kind: "discovery",
        stage: "store-idea",
        status: "proposed",
        taskStatus: "DONE",
        requests: 1,
        tokens: 420,
        cache: 32,
        ms: 2100,
        toolErrors: 0,
        truncated: 0,
        roles: ["explorer"],
        tools: [],
        turns: [{ role: "explorer", phase: "response", tokens: 420, ms: 2100, tools: [] }],
        notes: "private-synthetic-note",
      };
      const [main] = topics;
      assert.ok(main);
      const attempts = [
        { lane: "ds1214", started: now - 12 * 60_000, digit: "8" },
        { lane: "glimmer", started: now - 6 * 60_000, digit: "9" },
      ];
      const rows = [
        ...topics.map(({ id, area, slot, base, ideaHash, started, mode }, index) => ({
          ...discovery,
          lane: proposals[index]![6],
          area,
          slot,
          symbol: proposals[index]![2],
          ideaId: id,
          base,
          ideaHash,
          started,
          ended: started + discovery.ms,
          mode,
        })),
        ...attempts.map(({ lane, started, digit }, index) => ({
          ...done,
          id: main.id,
          base: main.base,
          revision,
          area: main.area,
          slot: main.slot,
          lane,
          started,
          ended: started + done.ms,
          contentHash: digit.repeat(64),
          inspection: { hash: digit.repeat(64) },
          patch: digit.repeat(64),
          independent: { implementationChanged: true },
          lines: [4 + index, 2],
          hunks: [`-1,2 +1,${4 + index}`],
          review: "pending",
          integration: "not-integrated",
        })),
        {
          ...discovery,
          lane: "inkling",
          area: "search",
          symbol: "scriptLanguage",
          status: "invalid",
          stage: "propose",
          started: now - 60 * 60_000,
          ended: now - 60 * 60_000 + discovery.ms,
          rejection: "length",
          truncated: 1,
        },
      ];
      await rename(workerReceipt, `${workerReceipt}.single`);
      for (const row of rows)
        await writeFile(
          resolve(improvementDir, "runs", `${row.started}.json`),
          JSON.stringify(row),
        );
      await writeFile(
        `${statusFile}.tmp`,
        JSON.stringify({
          ...summary,
          checked: now,
          state: "draft",
          lanes: summary.lanes.map((s) => ({
            ...s,
            checked: now,
            state: s.lane === "ds1214" ? "queued" : s.state,
          })),
          total: rows.length,
          controlRuns: 0,
          directions: topics.map(({ area }) => ({
            area,
            proposals: 1,
            readyForTests: area === "client" ? 1 : 0,
            verified: 0,
          })),
          topics,
        }),
      );
      await rename(`${statusFile}.tmp`, statusFile);
      const dark = process.env.SCRAPYARD_INBOX_DARK === "1";
      const compare = (tab: Page, device: "desktop" | "mobile") =>
        measureInbox(tab, sid, device, attempts[0]!.started, dark ? folder : undefined);
      const inferences = () =>
        modelRequests.filter((request) => request.startsWith("POST ")).length;
      const requestsBefore = inferences();
      const desktop = await compare(page, "desktop");
      const mobile = await compare(phone, "mobile");
      assert.equal(inferences(), requestsBefore);
      assert.equal(server.services.store.getSession(sid).workflowMode, "ACT");
      assert.equal(server.services.store.getSession(archived.id).workflowMode, "PLAN");
      await writeFile(
        resolve(folder, "inbox.json"),
        `${JSON.stringify({ desktop, mobile }, null, 2)}\n`,
      );
      console.log("Verified grouped proposals, filtering, run details and draft continuity");
      const activity = await measureAgentActivity(
        page,
        phone,
        server.services.store,
        sid,
        dark ? folder : undefined,
      );
      assert.equal(inferences(), requestsBefore);
      assert.equal(server.services.store.getSession(sid).workflowMode, "ACT");
      assert.equal(server.services.store.getSession(archived.id).workflowMode, "PLAN");
      await writeFile(
        resolve(folder, "agent-activity.json"),
        `${JSON.stringify(activity, null, 2)}\n`,
      );
      console.log(
        "Verified inline subagents, live tool and result updates and return to each draft",
      );
      await projects();
    }
  });

  if (!projectOnly)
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
