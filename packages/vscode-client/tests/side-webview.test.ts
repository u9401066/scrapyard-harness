/// <reference lib="dom" />
import { join } from "node:path";
import { presentImprovement, presentOutput } from "@scrapyard/client/presentation";
import { build } from "esbuild";
import { chromium, type Page } from "playwright";
import { expect, it, vi } from "vitest";
import type { Uri, Webview } from "vscode";
import { fencedExamples, fencedReply } from "../../client/tests/fence-fixture.js";
import { improvementFixture } from "../../client/tests/improvement-fixture.js";
import { improvementHtml } from "../src/chat-improvement.js";
import { chatHtml } from "../src/chat-view.js";

vi.mock("vscode", () => ({ Uri: { joinPath: (...parts: string[]) => parts.join("/") } }));

async function withChat(
  run: (context: {
    page: Page;
    receive: (msg: object) => Promise<void>;
    sent: Record<string, unknown>[];
  }) => Promise<void>,
  render = chatHtml,
) {
  const bundle = await build({
    entryPoints: ["packages/vscode-client/src/chat-webview.ts"],
    bundle: true,
    platform: "browser",
    outdir: "dist",
    write: false,
    metafile: true,
  });
  // Validate transport receipts in the host. Pulling the schema runtime into
  // this thin renderer previously added over 850 KiB to each chat bundle.
  const entry = Object.values(bundle.metafile.outputs).find((output) => output.entryPoint);
  expect(entry).toBeDefined();
  expect(Object.keys(entry!.inputs).some((path) => /node_modules[/\\]zod[/\\]/.test(path))).toBe(
    false,
  );
  const origin = "https://webview.test";
  const html = render(
    {
      cspSource: origin,
      asWebviewUri: (path: string) => origin + "/" + path,
    } as unknown as Webview,
    "dist" as unknown as Uri,
  );
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
    const errors: string[] = [];
    const sent: Record<string, unknown>[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.exposeFunction("sendToHost", (msg: Record<string, unknown>) => sent.push(msg));
    await page.addInitScript("window.acquireVsCodeApi = () => ({postMessage: window.sendToHost})");
    const theme = `body{background:#1f1f1f;--vscode-foreground:#ddd;--vscode-editor-background:#1f1f1f;
      --vscode-panel-border:#454545;--vscode-textLink-foreground:#70b9ff;--vscode-descriptionForeground:#bcbcbc;
      --vscode-textBlockQuote-background:#2c3035;--vscode-input-background:#313131;--vscode-focusBorder:#0078d4;
      --vscode-button-background:#0078d4;--vscode-button-foreground:white;--vscode-button-secondaryBackground:#353535;
      --vscode-font-size:15px;--vscode-font-family:system-ui;--vscode-testing-iconPassed:#97d9ac;
      --vscode-editorWarning-foreground:#f1c67b;--vscode-errorForeground:#ffa5a8}`;
    await page.route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") return route.fulfill({ contentType: "text/html", body: html });
      const asset = bundle.outputFiles.find((f) => f.path.endsWith(path));
      if (!asset) return route.abort();
      return path.endsWith(".js")
        ? route.fulfill({ contentType: "text/javascript", body: asset.text })
        : route.fulfill({ contentType: "text/css", body: theme + asset.text });
    });
    await page.goto(origin);
    const receive = async (msg: object) =>
      page.evaluate((data) => {
        window.dispatchEvent(new MessageEvent("message", { data }));
      }, msg);
    await run({ page, receive, sent });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}

it("[ide.improvement] expands evidence and follows the selected thread without granting chat actions", async () => {
  await withChat(async ({ page, receive, sent }) => {
    const { progress } = improvementFixture(Date.now());
    const thread = "0123456789abcdef0123";
    const work = { thread, target: "codeCaption", topic: "caption-crlf" } as const;
    const first = progress.runs[0]!;
    first.area = "client";
    first.work = {
      ...work,
      variant: 1,
      hunks: 1,
      added: 3,
      removed: 2,
      checked: true,
      changed: true,
    };
    first.turns = [
      { role: "coder", phase: "tool", tools: ["coder.apply_patch"], tokens: 700, ms: 1400 },
      { role: "verifier", phase: "tool", tools: ["verifier.git.diff"], tokens: 400, ms: 1000 },
    ];
    const older = progress.runs[2]!;
    older.area = "client";
    older.work = { ...work, variant: 2, checked: true, changed: true };
    older.behavior = false;
    older.behaviorResult = "not-run";
    const view = presentImprovement(progress);
    const current = view.threads[0]!;
    expect(current.runs).toHaveLength(2);
    const panel = page.locator("main");
    const selected = panel.locator(":scope > details").first();
    const latest = selected.locator(".runs details").first();
    await receive({ type: "progress", view });
    expect(await selected.innerText()).toContain(current.title);
    expect(await selected.innerText()).toContain(current.next);
    expect(await selected.innerText()).toContain("codeCaption");
    expect(await selected.innerText()).not.toContain("coder.apply_patch");
    await latest.locator("summary").click();
    expect(await latest.innerText()).toMatch(
      /提交局部修改[\s\S]*coder.apply_patch[\s\S]*檢視修改差異/,
    );
    expect(await latest.innerText()).toContain("+3 −2 行");
    expect(await latest.innerText()).toContain("檢視版本與交付內容一致");
    if (process.env.SCRAPYARD_QA_CAPTURE) {
      await page.setViewportSize({ width: 980, height: 860 });
      await page.screenshot({
        path: join(process.env.SCRAPYARD_QA_CAPTURE, "ide-improvement-desktop.png"),
      });
      await page.setViewportSize({ width: 360, height: 940 });
      await page.screenshot({
        path: join(process.env.SCRAPYARD_QA_CAPTURE, "ide-improvement.png"),
      });
      await page.setViewportSize({ width: 360, height: 720 });
    }
    await page.getByRole("button", { name: /^待審/ }).click();
    expect(await panel.locator(":scope > details:visible").count()).toBe(1);
    await latest.locator("summary").focus();
    await page.evaluate(() => scrollBy(0, 70));
    const before = await page.evaluate(() => window.scrollY);
    current.summary = "<img src=x onerror=alert(1)>";
    await receive({ type: "progress", view });
    expect(await panel.locator("img").count()).toBe(0);
    expect(await selected.innerText()).toContain(current.summary);
    expect(await latest.locator("summary").evaluate((el) => document.activeElement === el)).toBe(
      true,
    );
    expect(await latest.locator("pre").isVisible()).toBe(true);
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
    expect(await page.getByRole("button", { name: /^待審/ }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    for (const width of [320, 980]) {
      await page.setViewportSize({ width, height: 650 });
      expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.getByRole("button", { name: /^需處理/ }).click();
    expect(await selected.isVisible()).toBe(false);
    await page.getByRole("button", { name: /^全部/ }).click();
    await page.getByText("模型派工與額度").click();
    expect(await page.locator("#scheduling").innerText()).toContain("DS1214");
    await page.getByRole("button", { name: "開啟文字紀錄" }).click();
    await vi.waitFor(() => expect(sent).toEqual([{ type: "ready" }, { type: "report" }]));
    await receive({ type: "progress", view: null });
    expect(await panel.innerText()).toBe("");
    expect(await page.locator("#scheduling").isVisible()).toBe(false);
    expect(await page.getByRole("button", { name: "開啟文字紀錄" }).isDisabled()).toBe(true);
  }, improvementHtml);
});

it("[ide.fences] renders the shared reply and posts each original code body from the bundled IDE webview", async () => {
  await withChat(async ({ page, receive, sent }) => {
    await page.setViewportSize({ width: 500, height: 1300 });
    await receive({
      type: "state",
      id: "fences",
      title: "程式碼檢視",
      project: "",
      tone: "neutral",
      progress: "已完成",
      planPending: false,
      approvals: [],
      lines: [{ seq: 1, author: "Scrapyard", assistant: true, content: fencedReply }],
    });
    const blocks = page.locator("article .codepanel");
    expect(await blocks.count()).toBe(fencedExamples.length);
    for (const [index, [caption, original]] of fencedExamples.entries()) {
      const block = blocks.nth(index);
      expect(await block.locator("summary").textContent()).toBe(caption);
      const code = block.locator("code");
      if (index === 0) {
        // Chromium does not paint a lone CR assigned via textContent as a new line.
        const rows = await code.evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.top))
            .size;
        });
        expect(rows).toBe(2);
      }
      expect(await code.textContent()).toBe(original.replace(/\r\n?/g, "\n"));
      expect(await block.locator("code em").count()).toBe(0);
      await block.getByRole("button", { name: "複製程式碼" }).click();
      await vi.waitFor(() => expect(sent.at(-1)).toEqual({ type: "copy", text: original }));
    }
    expect(sent.filter((m) => m.type === "copy")).toHaveLength(fencedExamples.length);
    if (process.env.SCRAPYARD_QA_CAPTURE)
      await page.screenshot({ path: join(process.env.SCRAPYARD_QA_CAPTURE, "fences-ide.png") });
  });
});

it("[ide.side] runs the bundled webview with a selection, /btw during a turn, side retry, and a draft-only return", async () => {
  await withChat(async ({ page, receive, sent }) => {
    const excerpt = "驗證信有效時間為 15 分鐘，重寄間隔為 60 秒。";
    const main = {
      type: "state",
      id: "parent",
      title: "更新行動版登入說明",
      project: "demo",
      tone: "neutral",
      progress: "進行中",
      planPending: false,
      approvals: [],
      lines: [
        { seq: 4, author: "Scrapyard", assistant: true, content: excerpt },
        { seq: 5, author: "你", content: "主對話的新問題" },
      ],
    };
    await receive({ ...main, planPending: true, planSeq: 18 });
    await receive({ ...main, planPending: true, planSeq: 19 });
    await page.getByRole("button", { name: "核准計畫" }).click();
    await vi.waitFor(() =>
      expect(sent.at(-1)).toMatchObject({
        type: "decision",
        id: "parent",
        approved: true,
        planSeq: 19,
      }),
    );
    await receive(main);
    const input = page.locator("textarea");
    await input.fill("保留我的草稿");
    const notice = page.getByLabel("模型輸出紀錄");
    const cut = {
      kind: "output-limit",
      attempt: 1,
      limit: 2,
      outputTokens: 1024,
      nextOutputTokens: 2048,
    } as const;
    await receive({ ...main, output: presentOutput({ latestRejection: cut }) });
    expect(await notice.innerText()).toContain("可加量重試至 2,048 tokens");
    await notice.locator("summary").click();
    await input.focus();
    await receive({
      ...main,
      output: presentOutput({
        latestRejection: { ...cut, attempt: 2, outputTokens: 2048, nextOutputTokens: null },
      }),
    });
    expect(await notice.innerText()).toContain("無法再加量");
    expect(await notice.innerText()).toContain("未採用這次不完整的回覆");
    expect(await input.evaluate((node) => document.activeElement === node)).toBe(true);
    expect(await input.inputValue()).toBe("保留我的草稿");
    expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.SCRAPYARD_QA_CAPTURE)
      await page.screenshot({ path: join(process.env.SCRAPYARD_QA_CAPTURE, "output-ide.png") });
    await receive(main);
    expect(await notice.isVisible()).toBe(false);
    const reply = page.locator("article").first();
    expect(await reply.getAttribute("data-vscode-context")).toContain("scrapyardReply");
    await reply.locator(".prose").evaluate((node) => {
      window.getSelection()?.selectAllChildren(node);
      node.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await receive({ type: "askSelection" });
    await vi.waitFor(() =>
      expect(sent.at(-1)).toMatchObject({ type: "side", id: "parent", sourceSeq: 4, excerpt }),
    );
    expect(await input.inputValue()).toBe("保留我的草稿");
    await input.press("Enter");
    await vi.waitFor(() => expect(sent.at(-1)?.type).toBe("send"));
    await input.fill("/btw 這樣設計的理由？");
    await input.press("Enter");
    await vi.waitFor(() =>
      expect(sent.at(-1)).toMatchObject({
        type: "side",
        sourceSeq: 5,
        question: "這樣設計的理由？",
      }),
    );
    const draft = sent.at(-1)?.draft;
    await input.fill("另一段草稿");
    await receive({ type: "sideOpened", id: "parent", draft });
    expect(await input.inputValue()).toBe("另一段草稿");
    const state = {
      ...main,
      id: "child",
      project: "",
      title: "側邊對話 · 更新行動版登入說明",
      progress: "唯讀 · 參考主對話至 #4",
      side: { sourceSeq: 4, excerpt },
      lines: [],
    };
    await receive(state);
    const question = "為什麼要分開設定這兩個時間？";
    await receive({ type: "start", id: "child", question });
    await vi.waitFor(() =>
      expect(sent.at(-1)).toMatchObject({ type: "send", id: "child", content: question }),
    );
    const messageId = sent.at(-1)?.messageId;
    await receive({ type: "error", id: "child", messageId, message: "連線中斷" });
    expect(await input.inputValue()).toBe(question);
    await input.press("Enter");
    await vi.waitFor(() => expect(sent.filter((t) => t.messageId === messageId)).toHaveLength(2));
    const lines = [
      { seq: 1, author: "你", content: question },
      {
        seq: 2,
        author: "Scrapyard",
        assistant: true,
        messageId,
        content:
          "15 分鐘是連結的使用期限，讓收信有延遲的人也能登入。\n\n60 秒則是兩次寄信之間的最短間隔，可以減少重複寄信。",
      },
    ];
    await receive({ ...state, lines });
    await receive({ type: "sent", id: "child", messageId });
    expect(await page.locator("#source").innerText()).toBe(excerpt);
    expect(await page.locator("#activity").isVisible()).toBe(false);
    expect(await page.locator("article").count()).toBe(2);
    expect(await page.locator("body").innerText()).not.toContain("主對話的新問題");
    expect(await input.inputValue()).toBe("");
    expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
    await page.setViewportSize({ width: 520, height: 620 });
    await input.fill("如果使用者沒收到信，畫面該怎麼提示？");
    if (process.env.SCRAPYARD_QA_CAPTURE)
      await page.screenshot({ path: join(process.env.SCRAPYARD_QA_CAPTURE, "side-chat.png") });
    await page.getByRole("button", { name: "帶回主對話草稿" }).click();
    await vi.waitFor(() =>
      expect(sent.at(-1)).toEqual({ type: "bringBack", id: "child", messageId }),
    );
    await receive(main);
    await receive({ type: "appendAnswer", id: "parent", text: "摘要" });
    expect(await input.inputValue()).toBe("另一段草稿\n\n摘要");
    expect(sent.filter((s) => s.type === "send" && s.id === "parent")).toHaveLength(1);
  });
});
