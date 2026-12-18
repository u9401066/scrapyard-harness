import { chatLabels, codeCaption } from "@scrapyard/client/presentation";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import WorkspaceHost from "./__tests__/WorkspaceHost.svelte";
import CodeBlock from "./CodeBlock.svelte";
import ScrapyardDiagnostics from "./ScrapyardDiagnostics.svelte";

afterEach(() => vi.unstubAllGlobals());

it("[chat.live] keeps the draft, focus and collapsed code when a tool decision appears and clears", async () => {
	const session = { id: "test", title: "Project", repoId: "demo", updatedAt: Date.now() };
	const code = "const n = 42;";
	let waiting = false;
	let feed: MockEventSource;
	class MockEventSource {
		onmessage?: (event: MessageEvent) => void;
		close = vi.fn();
		constructor() {
			feed = this;
		}
	}
	vi.stubGlobal("EventSource", MockEventSource);
	const notify = () =>
		feed.onmessage?.(
			new MessageEvent("message", {
				data: JSON.stringify({ catalog: true, operations: true }),
			}),
		);
	vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
		switch (String(input).replace("/workspaces/api/", "")) {
			case "models":
				return Response.json({ data: [] });
			case "sessions?approvals=counts":
				return Response.json([session]);
			case "sessions/test/task-route":
				return Response.json({ status: "RUNNING", workflowMode: "ACT", steps: [], agentRuns: [] });
			case "sessions/test/checkpoints":
				return Response.json([]);
			case "sessions/test/messages":
				return Response.json({
					messages: [
						{ seq: 1, payload: { role: "user", content: "Show the code" } },
						{ seq: 2, payload: { role: "assistant", content: `\`\`\`ts\n${code}\n\`\`\`` } },
					],
					more: false,
				});
			case "sessions/test/workbench":
				return Response.json({
					controls: { paused: false },
					approvals: waiting ? [{ id: "request", tool: "terminal", summary: "Run tests" }] : [],
				});
			default:
				throw new Error(`Unexpected request ${input}`);
		}
	});
	render(WorkspaceHost);
	const toggle = page.getByRole("button", { name: codeCaption("ts", code) });
	await toggle.click();
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("保留草稿");
	const approve = page.getByRole("button", { name: chatLabels.allowOnce });
	for (const pending of [true, false]) {
		waiting = pending;
		notify();
		if (pending) await expect.element(approve).toBeVisible();
		else await expect.element(approve).not.toBeInTheDocument();
		await expect.element(draft).toHaveValue("保留草稿");
		await expect.element(draft).toHaveFocus();
		await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
	}
});

it("[chat.diagnostics] opens a diagnostics subscription only on demand and closes it when the drawer folds", async () => {
	const connect = vi.fn(),
		close = vi.fn();
	vi.stubGlobal(
		"EventSource",
		class {
			constructor(url: string) {
				connect(url);
			}
			close = close;
		},
	);
	render(ScrapyardDiagnostics, { id: "example" });
	expect(connect).not.toHaveBeenCalled();
	const summary = page.getByText(chatLabels.diagnostics, { exact: true });
	await summary.click();
	await vi.waitFor(() =>
		expect(connect).toHaveBeenCalledWith("/workspaces/api/sessions/example/diagnostics"),
	);
	await summary.click();
	await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
});

it("[chat.code] folds the upstream highlighted code block and keeps its exact source available when reopened", async () => {
	const rawCode = "  const boiling = 212;";
	render(CodeBlock, { code: rawCode, rawCode, language: "ts" });
	const toggle = page.getByRole("button", { name: codeCaption("ts", rawCode) });
	const output = page.getByText("const boiling = 212;", { exact: true });
	await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
	const copy = page.getByTitle("Copy to clipboard").element();
	expect(copy.getBoundingClientRect().bottom).toBeLessThanOrEqual(
		output.element().getBoundingClientRect().top,
	);
	await toggle.click();
	await expect.element(output).not.toBeVisible();
	await toggle.click();
	await expect.element(output).toBeVisible();
	expect(output.element().textContent).toBe(rawCode);
});

it("[chat.retry] starts the first Harness session in the upstream composer and retries a failed send with the original turn ID", async () => {
	const session = { id: "chat-1", repoId: "", title: "新對話", updatedAt: Date.now() };
	let created = 0;
	const turns: { messageId: string; content: string }[] = [];
	const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
		const path = String(input).replace("/workspaces/api/", "");
		if (path === "models") return Response.json({ data: [{ id: "scrapyard/demo" }] });
		if (path === "sessions" && options?.method === "POST") {
			created++;
			return Response.json(session);
		}
		if (path === "sessions?approvals=counts") return Response.json([]);
		if (path === "sessions/chat-1/messages") return Response.json({ messages: [], more: false });
		if (path === "sessions/chat-1/chat") {
			turns.push(JSON.parse(String(options?.body)));
			return turns.length === 1
				? Response.json({ error: "暫時無法送出" }, { status: 503 })
				: Response.json({});
		}
		throw new Error("Unexpected request " + path);
	});
	vi.stubGlobal("fetch", fetchMock);
	vi.stubGlobal(
		"EventSource",
		class {
			close() {}
		},
	);
	render(WorkspaceHost);
	const suggestion = page.getByRole("button", { name: "規劃實作" });
	await suggestion.click();
	// The native textarea stays editable until Harness acknowledges the turn.
	const draft = page.getByPlaceholder("輸入訊息…");
	await expect.element(draft).toHaveValue("請幫我規劃實作步驟：");
	await expect.element(draft).toHaveFocus();
	await page.getByRole("button", { name: chatLabels.send }).click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("暫時無法送出");
	await expect.element(draft).toHaveValue("請幫我規劃實作步驟：");
	await page.getByRole("button", { name: chatLabels.send }).click();
	await expect.element(draft).toHaveValue("");
	expect(created).toBe(1);
	expect(turns).toHaveLength(2);
	expect(turns[1]).toEqual(turns[0]);
	expect(turns[0].messageId).toBeTruthy();
});

it("[desk.approval] shows the actual request and a single in-flow decision, with the original gateway message on demand", async () => {
	const size = [innerWidth, innerHeight] as const;
	await page.viewport(390, 844);
	try {
		const objective =
			"/plan 修正登入逾時後的重試流程\n\n驗收條件\nAPI 回傳 401 時顯示登入畫面，保留尚未送出的訂單。";
		const decisions: unknown[] = [];
		const raw =
			"PlanSpec waiting for approval (Session test)\n\nSession ID: `test`\n- 更新規則\n  Verify: npm test";
		vi.stubGlobal(
			"EventSource",
			class {
				close = vi.fn();
			},
		);
		vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
			const path = String(input).split("/workspaces/api/")[1]!;
			if (path === "sessions?approvals=counts")
				return Response.json([
					{ id: "test", repoId: "api", title: "/plan 修正逾時\n驗收說明", updatedAt: Date.now() },
				]);
			if (path === "models") return Response.json({ data: [] });
			if (path.endsWith("/task-route"))
				return Response.json({
					status: "WAITING_APPROVAL",
					planSeq: 17,
					workflowMode: "PLAN",
					steps: [{ id: "fix", title: "更新規則", verification: "npm test", status: "PENDING" }],
					agentRuns: [],
				});
			if (path.endsWith("/checkpoints")) return Response.json([]);
			if (path.endsWith("/workbench"))
				return Response.json({ approvals: [], controls: { paused: false } });
			if (path.endsWith("/approval")) {
				decisions.push(JSON.parse(String(init?.body)));
				return Response.json({});
			}
			if (path.includes("/messages"))
				return Response.json({
					messages: path.includes("?")
						? []
						: [
								{ seq: 1, payload: { role: "user", content: objective } },
								{ seq: 2, payload: { role: "assistant", content: raw } },
							],
					more: false,
				});
			throw Error(path);
		});
		render(WorkspaceHost);
		const log = page.getByLabelText("專案對話紀錄");
		await expect.element(log.getByText(/\/plan 修正登入/)).toBeVisible();
		await expect.element(log.getByText("驗證 · npm test")).toBeVisible();
		const original = log.getByText("原始規劃訊息");
		await expect.element(original).toBeVisible();
		expect(original.element().closest("details")?.open).toBe(false);
		const decision = log.getByRole("button", { name: "核准計畫" });
		for (const [width, height] of [
			[390, 844],
			[320, 680],
			[360, 740],
		] as const) {
			await page.viewport(width, height);
			await vi.waitFor(() => {
				expect(
					log
						.getByText(/\/plan 修正登入/)
						.element()
						.getBoundingClientRect().top,
				).toBeGreaterThanOrEqual(log.element().getBoundingClientRect().top);
				expect(decision.element().getBoundingClientRect().bottom).toBeLessThan(
					page.getByPlaceholder("輸入開發需求或接續指令…").element().getBoundingClientRect().top,
				);
			});
			expect(log.element().scrollWidth).toBeLessThanOrEqual(log.element().clientWidth);
		}
		await original.click();
		await expect.element(log.getByText(/PlanSpec waiting/)).toBeVisible();
		await original.click();
		const composer = page.getByPlaceholder("輸入開發需求或接續指令…");
		await composer.fill("保留意見");
		await expect.element(log.getByRole("button", { name: "核准計畫" })).toBeVisible();
		expect(decisions).toEqual([]);
		await log.getByRole("button", { name: "退回計畫" }).click();
		await vi.waitFor(() => expect(decisions).toEqual([{ approved: false, planSeq: 17 }]));
		await expect.element(composer).toHaveValue("保留意見");
	} finally {
		await page.viewport(...size);
	}
});

it("[desk.promote] reviews selected text, cancels without writing and preserves a draft in the same conversation with no pre-existing repo", async () => {
	const session = { id: crypto.randomUUID(), repoId: "", title: "一個點子", updatedAt: Date.now() };
	const posts: Record<string, unknown>[] = [];
	const loaded = Promise.withResolvers<void>();
	vi.stubGlobal(
		"EventSource",
		class {
			close() {}
		},
	);
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, opts?: RequestInit) => {
		const path = String(input).replace("/workspaces/api/", "");
		if (path === "models") return Response.json({ data: [] });
		if (path === "sessions?approvals=counts") {
			await loaded.promise;
			return Response.json([session]);
		}
		if (path === "sessions/" + session.id + "/messages")
			return Response.json({
				messages: [
					{ seq: 1, payload: { role: "user", content: "不要帶走這段" } },
					{ seq: 2, payload: { role: "assistant", content: "先討論" } },
					{ seq: 3, payload: { role: "user", content: "做一個計時器" } },
					{ seq: 4, payload: { role: "assistant", content: "每秒變更數字" } },
				],
				more: false,
			});
		if (path === "workspace/projects") return Response.json({ projects: [] });
		if (path === "workspace/projects/work") {
			const body = JSON.parse(String(opts?.body));
			if (body.action === "read") return Response.json({ projects: [], items: [] });
			posts.push(body);
			session.repoId = "timer";
			return Response.json({
				projects: [{ id: "p", name: "讀書" }],
				items: [
					{
						id: body.id,
						projectId: "p",
						objective: body.objective,
						members: [{ repoId: "timer", sessionId: session.id }],
					},
				],
			});
		}
		if (path === "sessions/" + session.id + "/messages?afterSeq=4")
			return Response.json({ messages: [], more: false });
		if (path === "sessions/" + session.id + "/task-route")
			return Response.json({ status: "RUNNING", workflowMode: "PLAN", steps: [], agentRuns: [] });
		if (path === "sessions/" + session.id + "/checkpoints") return Response.json([]);
		if (path === "sessions/" + session.id + "/workbench")
			return Response.json({ controls: { paused: false }, approvals: [] });
		throw Error("Unexpected request " + path);
	});
	render(WorkspaceHost);
	await expect.element(page.getByPlaceholder("正在載入對話…")).toBeVisible();
	expect(page.getByPlaceholder("正在載入對話…").element().closest("[inert]")).not.toBeNull();
	loaded.resolve();
	const button = (name: string) => page.getByRole("button", { name, exact: true });
	const draft = page.getByPlaceholder("輸入訊息…");
	await draft.fill("保留草稿");
	await button("轉為專案").click();
	await button("取消").click();
	await expect.element(draft).toHaveValue("保留草稿");
	expect(posts).toHaveLength(0);
	await button("轉為專案").click();
	await page.getByLabelText("新專案名稱").fill("讀書");
	await page.getByLabelText("儲存庫名稱").fill("../bad");
	await expect.element(page.getByLabelText("工作目標")).toHaveValue("做一個計時器");
	await page.getByText("從對話挑選內容").click();
	await button("加入驗收條件").click();
	await expect.element(button("確認轉為專案")).toBeDisabled();
	await page.getByLabelText("儲存庫名稱").fill("timer");
	await button("確認轉為專案").click();
	const projectDraft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await expect.element(projectDraft).toHaveValue("保留草稿");
	expect(posts).toEqual([
		{
			id: expect.any(String),
			action: "promote",
			sessionId: session.id,
			approved: true,
			throughSeq: 4,
			target: { kind: "fresh", name: "讀書", repoId: "timer" },
			objective: "做一個計時器",
			acceptance: "每秒變更數字",
		},
	]);
	await expect.element(page.getByText("不要帶走這段", { exact: true })).toBeVisible();
	await button("將目標加入草稿").click();
	await expect.element(projectDraft).toHaveValue("保留草稿\n\n做一個計時器");
});
