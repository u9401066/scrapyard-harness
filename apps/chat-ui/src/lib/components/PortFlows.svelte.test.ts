import { type CheckpointNote, type ReviewBatch, reviewBatchSchema } from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import { createComposerDrafts } from "../stores/composerDrafts";
import WorkspaceHost from "./__tests__/WorkspaceHost.svelte";

const desktop = { width: innerWidth, height: innerHeight };
const button = (name: string | RegExp) =>
	page.getByRole("button", { name, exact: typeof name === "string" });
const link = (name: string | RegExp) => page.getByRole("link", { name });
const catalog = "sessions?approvals=counts";
const sha = "a".repeat(40);
const files = ["docs/help.md", "src/login.ts"];
const project = {
	id: "first",
	title: "登入提示",
	repoId: "portal",
	updatedAt: Date.now(),
	status: "RUNNING",
};
let feed: { onmessage?: (e: MessageEvent) => void };
function notify(flags: Record<string, boolean>) {
	feed.onmessage?.(new MessageEvent("message", { data: JSON.stringify(flags) }));
}

beforeEach(async () => {
	await page.viewport(1200, 800);
	vi.stubGlobal(
		"EventSource",
		class {
			onmessage?: (e: MessageEvent) => void;
			constructor() {
				feed = this;
			}
			close() {}
		},
	);
});
afterEach(async () => {
	vi.unstubAllGlobals();
	await page.viewport(desktop.width, desktop.height);
});

function mount(handle: (path: string, options?: RequestInit) => Response) {
	vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
		const path = url.replace("/workspaces/api/", "");
		if (path === "models") return Response.json({ data: [] });
		if (path.endsWith("/messages")) return Response.json({ messages: [], more: false });
		if (path.endsWith("/task-route"))
			return Response.json({ status: "RUNNING", workflowMode: "ACT", steps: [], agentRuns: [] });
		if (path.endsWith("/workbench"))
			return Response.json({ controls: { paused: false }, approvals: [] });
		if (path.endsWith("/checkpoints")) return Response.json([{ sha, label: "after-tool:demo" }]);
		return handle(path, options);
	});
	return render(WorkspaceHost);
}

it("[chat.drafts] restores the correct draft and retry ID after switching chats", async () => {
	const turns: unknown[] = [];
	mount((path, options) => {
		if (path === catalog)
			return Response.json([project, { ...project, id: "second", title: "重設密碼" }]);
		if (path === "sessions/first/chat") {
			turns.push(JSON.parse(String(options?.body)));
			return turns.length === 1
				? Response.json({ error: "稍後重試" }, { status: 503 })
				: Response.json({});
		}
		throw new Error(path);
	});
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("尚未送出");
	await button("送出").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("稍後重試");
	await link("重設密碼").click();
	await expect.element(draft).toHaveValue("");
	await draft.fill("另一份草稿");
	await link("登入提示").click();
	await expect.element(draft).toHaveValue("尚未送出");
	await button("送出").click();
	await expect.element(draft).toHaveValue("");
	expect(turns).toHaveLength(2);
	expect(turns[1]).toEqual(turns[0]);
	await link("重設密碼").click();
	await expect.element(draft).toHaveValue("另一份草稿");
});

it("[chat.delivery] clears a delivered background turn without deleting newer text or sharing drafts across mounts", () => {
	const cache = createComposerDrafts();
	const retry = { id: "turn", text: "first", session: "one" };
	cache.saveComposerDraft("one", { draft: "new", retry });
	cache.delivered(retry);
	expect(createComposerDrafts().takeComposerDraft("one").draft).toBe("");
	expect(cache.takeComposerDraft("one")).toEqual({ draft: "new" });
	cache.saveComposerDraft("one", { draft: "first", retry });
	cache.delivered(retry);
	expect(cache.takeComposerDraft("one").draft).toBe("");
});

it("[catalog.pending] combines project search with live pending counts for unopened sessions", async () => {
	let waiting = true;
	mount((path) => {
		if (path !== catalog) throw new Error(path);
		return Response.json([
			project,
			{
				...project,
				id: "second",
				repoId: "CLIENT",
				title: "註冊流程",
				status: waiting ? "WAITING_APPROVAL" : "RUNNING",
				pendingToolApprovals: waiting ? 2 : 0,
			},
		]);
	});
	await button(/待核准.*1 個對話/).click();
	await expect.element(link("登入提示")).not.toBeInTheDocument();
	await expect.element(link(/註冊流程.*3 項待核准/)).toBeVisible();
	const search = page.getByPlaceholder("搜尋對話");
	await search.fill("portal");
	await expect.element(page.getByText("找不到相符的對話")).toBeVisible();
	await search.fill("client");
	await expect.element(link(/註冊流程/)).toBeVisible();
	waiting = false;
	notify({ catalog: true });
	await expect.element(page.getByText("目前沒有待核准的對話")).toBeVisible();
	await button(/待核准.*0 個對話/).click();
	await expect.element(link(/註冊流程/)).toBeVisible();
});

it("[board.retry] follows a blocked task from Plan to Act and refreshes after one retry", async () => {
	let mode = "PLAN";
	const retries: unknown[] = [];
	vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
		const path = url.replace("/workspaces/api/", "");
		if (path === catalog) return Response.json([project]);
		if (path === "models") return Response.json({ data: [] });
		if (path === "sessions/first/messages") return Response.json({ messages: [], more: false });
		if (path === "sessions/first/checkpoints") return Response.json([]);
		if (path === "sessions/first/workbench")
			return Response.json({
				controls: { paused: false },
				approvals: [],
				queue: [],
				goals: [],
				proposals: [],
				nodes: 0,
			});
		if (path === "sessions/first/task-route")
			return Response.json({
				status: "RUNNING",
				workflowMode: mode,
				agentRuns: [],
				steps: [
					{
						id: "login",
						title: "核對登入提示",
						status: retries.length ? "DONE" : "BLOCKED",
						error: retries.length ? undefined : "缺少測試資料",
						verification: retries.length ? "驗證成功" : undefined,
					},
				],
			});
		if (path === "sessions/first/retry" && options?.method === "POST") {
			retries.push(JSON.parse(String(options.body)));
			return Response.json({});
		}
		throw new Error(path);
	});
	render(WorkspaceHost);
	await button("有任務受阻，查看任務看板").click();
	await expect.element(page.getByText("缺少測試資料")).toBeVisible();
	await page.getByText("執行控制", { exact: true }).click();
	const retry = button("重試受阻任務");
	await expect.element(button("立即回覆")).toBeVisible();
	await expect.element(retry).not.toBeInTheDocument();
	mode = "ACT";
	notify({ route: true });
	await retry.click();
	await expect.element(page.getByText("驗證成功")).toBeVisible();
	await expect.element(page.getByText("缺少測試資料")).not.toBeInTheDocument();
	await expect.element(retry).toBeDisabled();
	expect(retries).toEqual([{ bumpThinking: true, execute: true }]);
	await page.getByText(/工作區與同步/).click();
	await expect.element(button("複製工作樹與計畫")).toBeVisible();
	await expect.element(page.getByText(/副本需重新核准/)).toBeVisible();
});

function reviewFixture(notes: CheckpointNote[]) {
	const sent: { content: string; sourceClient: string; reviewBatch?: ReviewBatch }[] = [];
	const host = mount((path, options) => {
		if (path === catalog) return Response.json([project]);
		if (path === "sessions/first/review/comments") {
			notes.push({ seq: notes.length + 1, ...JSON.parse(String(options?.body)) });
			return Response.json({}, { status: 201 });
		}
		if (path.startsWith("sessions/first/review?")) {
			const file = new URLSearchParams(path.split("?")[1]).get("file");
			if (!file) return Response.json({ sha, files, notes, lines: [], comments: [] });
			return Response.json({
				sha,
				files: [file],
				comments: notes.filter((n) => n.file === file),
				lines: [
					{ old: null, new: 1, text: "+one" },
					{ old: null, new: 2, text: "+two" },
					{ old: null, new: null, text: "@@ -4 +4 @@" },
					{ old: 4, new: 4, text: " four" },
				],
			});
		}
		if (path === "sessions/first/steer") {
			const body = JSON.parse(String(options?.body));
			sent.push(body);
			if (body.reviewBatch && sent.length === 1) throw new TypeError("傳送失敗");
			return Response.json({
				id: crypto.randomUUID(),
				sessionId: sent.length === 2 ? "other" : "first",
				sourceClient: "WEB",
				content: body.content,
			});
		}
		throw new Error(path);
	});
	return { sent, host };
}
function note(seq: number, content: string): CheckpointNote {
	return { seq, sha, file: files[1], side: "old", line: 4, content };
}
it("[review.ranges] saves a multi-line note and restores inline text across file switches", async () => {
	const notes: CheckpointNote[] = [];
	const { sent } = reviewFixture(notes);
	if (innerWidth >= 768) await button("工作詳情").click();
	await button("程式碼變更").click();
	await page.getByTitle("評論 new 1").click();
	const editor = page.getByPlaceholder("逐行評論");
	await editor.fill("補上範例");
	await page.getByLabelText("結束行").selectOptions("2");
	await expect.element(page.getByText("新行 1–2")).toBeVisible();
	const picker = page.getByRole("combobox", { name: "檔案" });
	await picker.selectOptions(files[1]);
	await expect.element(editor).not.toBeInTheDocument();
	await picker.selectOptions(files[0]);
	await expect.element(editor).toHaveValue("補上範例");
	await button("儲存評論").click();
	await expect.element(button("傳給 agent")).toBeVisible();
	expect(notes).toEqual([
		{ seq: 1, sha, file: files[0], side: "new", line: 1, endLine: 2, content: "補上範例" },
	]);
	await button("傳給 agent").click();
	await expect.element(page.getByText("已將 1 則評論傳給 agent")).toBeVisible();
	expect(sent).toEqual([
		{
			content: `Checkpoint ${sha}\n\n"docs/help.md" (new 1–2)\n補上範例`,
			sourceClient: "WEB",
		},
	]);
});

it("[review.batch] retries a lost receipt across remount, excludes later arrivals and renews the key only after delivery", async () => {
	await page.viewport(390, 844);
	const notes: CheckpointNote[] = [
		{ ...note(1, "範例"), file: files[0], line: 1, endLine: 2, side: "new" },
		note(2, "檢查登入"),
	];
	const { sent, host } = reviewFixture(notes);
	if (innerWidth >= 768) await button("工作詳情").click();
	await button("程式碼變更").click();
	await page.getByText(/審查評論 · 2/).click();
	await button("全選").click();
	notes.push(note(3, "稍後再審"));
	notify({ review: true });
	await expect.element(page.getByText(/審查評論 · 3/)).toBeVisible();
	const send = button("傳送 2 則給 agent");
	await send.click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("傳送失敗");
	await send.click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("尚未收到相符的審查回執");
	await expect.element(send).toBeEnabled();
	await (await host).unmount();
	await render(WorkspaceHost);
	await button("程式碼變更").click();
	await page.getByText(/審查評論 · 3/).click();
	const reselect = async () => {
		await page.getByRole("checkbox", { name: /檢查登入/ }).click();
		await page.getByRole("checkbox", { name: /範例/ }).click();
		await send.click();
	};
	await reselect();
	await expect.element(page.getByText("已將 2 則評論傳給 agent")).toBeVisible();
	await expect.element(button("傳送 0 則給 agent")).toBeDisabled();
	expect(sent).toHaveLength(3);
	expect(sent[1]).toEqual(sent[0]);
	expect(sent[2]).toEqual(sent[0]);
	expect(reviewBatchSchema.parse(sent[0].reviewBatch)).toMatchObject({ sha, noteSeqs: [1, 2] });
	expect(sent[1].sourceClient).toBe("WEB");
	expect(sent[1].content).toContain(sha);
	expect(sent[1].content).toContain('"docs/help.md" (new 1–2)\n範例');
	expect(sent[1].content).toContain('"src/login.ts" (old 4)\n檢查登入');
	expect(sent[1].content).not.toContain("稍後再審");
	await reselect();
	await expect.element(button("傳送 0 則給 agent")).toBeDisabled();
	expect(sent).toHaveLength(4);
	expect(sent[3].reviewBatch?.requestId).not.toBe(sent[0].reviewBatch?.requestId);
	expect(sent[3].content).toBe(sent[0].content);
});

it("[review.limit] refuses oversized batches without truncating or splitting the request", async () => {
	const { sent } = reviewFixture(
		Array.from({ length: 5 }, (_, i) => note(i + 1, "x".repeat(4000))),
	);
	if (innerWidth >= 768) await button("工作詳情").click();
	await button("程式碼變更").click();
	await page.getByText(/審查評論 · 5/).click();
	await button("全選").click();
	await expect.element(button("傳送 5 則給 agent")).toBeDisabled();
	await expect.element(page.getByRole("alert")).toHaveTextContent("超過指示上限");
	await button("清除選取").click();
	await expect.element(button("傳送 0 則給 agent")).toBeDisabled();
	expect(sent).toHaveLength(0);
});

it("[organize.web] keeps the open chat and work in place while renaming, archiving and restoring from the rail", async () => {
	let title = "登入提示",
		archived = false;
	const writes: unknown[] = [];
	mount((path, options) => {
		if (path === catalog)
			return Response.json([{ ...project, title, archived, pendingToolApprovals: 1 }]);
		if (path !== "sessions/first/organize") throw Error(path);
		const body = JSON.parse(String(options?.body));
		writes.push(body);
		if (body.action === "rename") title = body.title;
		else archived = body.action === "archive";
		return Response.json({ sessionId: project.id, title, archived });
	});
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("未送出的資料");
	const more = () => button("對話選單 · " + title).click();
	const item = (name: string) => page.getByRole("menuitem", { name }).click();
	await more();
	await item("重新命名");
	await page.getByLabelText("對話名稱").fill("檢查登入");
	await button("儲存名稱").click();
	await expect.element(link("檢查登入")).toBeVisible();
	await more();
	await item("封存對話");
	await button("確認封存").click();
	await expect.element(link("檢查登入")).not.toBeInTheDocument();
	await expect.element(draft).toHaveValue("未送出的資料");
	await button(/待核准.*1 個對話/).click();
	await expect.element(link("檢查登入")).toBeVisible();
	await button("已封存").click();
	await more();
	await item("還原對話");
	await expect.element(page.getByText("尚無已封存的對話")).toBeVisible();
	await button("最近").click();
	await expect.element(link("檢查登入")).toBeVisible();
	expect(writes).toEqual([
		{ action: "rename", title: "檢查登入" },
		{ action: "archive" },
		{ action: "restore" },
	]);
});
it("[organize.mobile] rejects a stale rename without losing input or switching chats", async () => {
	await page.viewport(375, 740);
	let count = 0;
	mount((path) => {
		if (path === catalog) return Response.json([project]);
		if (path.endsWith("/organize")) {
			count++;
			return Response.json({ error: "do not display" }, { status: 409 });
		}
		throw Error(path);
	});
	await button("對話清單").click();
	await button("對話選單 · 登入提示").click();
	await page.getByRole("menuitem", { name: "重新命名" }).click();
	const input = page.getByLabelText("對話名稱");
	await input.fill("保留名稱");
	await button("儲存名稱").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("無法確認");
	await expect.element(input).toHaveValue("保留名稱");
	await button("取消").click();
	await expect.element(link("登入提示")).toBeVisible();
	expect(count).toBe(1);
	await link("登入提示").click();
});

it("[attachments.delivery] keeps local files per conversation, safely retries and resizes a wrapped draft", async () => {
	const turns: unknown[] = [];
	mount((path, options) => {
		if (path === catalog)
			return Response.json([project, { ...project, id: "second", title: "重設密碼" }]);
		if (path === "sessions/first/chat") {
			turns.push(JSON.parse(String(options?.body)));
			return turns.length === 1
				? Response.json({ error: "稍後重試" }, { status: 503 })
				: Response.json({});
		}
		throw new Error(path);
	});
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	const content = "請根據附件補上所有訂單金額上限與小數精度的邊界測試，並且記錄結果。";
	await userEvent.upload(
		page.getByLabelText("選擇附件"),
		new File(["const max = 100;"], "max.ts", { type: "text/plain" }),
	);
	await expect.element(button("預覽 max.ts")).toBeVisible();
	await link("重設密碼").click();
	await expect.element(button("預覽 max.ts")).not.toBeInTheDocument();
	await link("登入提示").click();
	await expect.element(button("預覽 max.ts")).toBeVisible();
	await draft.fill("/btw 這是甚麼");
	await button("送出").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("斜線指令");
	expect(turns).toHaveLength(0);
	await draft.fill(content);
	const textarea = draft.element() as HTMLTextAreaElement;
	await page.viewport(360, 800);
	await expect.poll(() => textarea.clientWidth).toBeLessThan(360);
	await expect.poll(() => textarea.scrollHeight - textarea.clientHeight).toBeLessThan(2);
	await page.viewport(1200, 800);
	await button("送出").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("稍後重試");
	await link("重設密碼").click();
	await expect.element(button("預覽 max.ts")).not.toBeInTheDocument();
	await link("登入提示").click();
	await expect.element(draft).toHaveValue(content);
	await button("送出").click();
	await expect.element(draft).toHaveValue("");
	await expect.element(button("預覽 max.ts")).not.toBeInTheDocument();
	expect(turns).toHaveLength(2);
	expect(turns[0]).toMatchObject({
		content,
		attachments: [{ name: "max.ts", type: "text/plain", data: "const max = 100;" }],
	});
	expect(turns[1]).toEqual(turns[0]);
});
