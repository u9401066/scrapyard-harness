import { chatLabels, codeCaption } from "@scrapyard/client/presentation";
import type { TaskRoute } from "@scrapyard/protocol";
import { afterEach, assert, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import { fencedExamples, fencedReply } from "../../../../../packages/client/tests/fence-fixture";
import { page as state } from "./__tests__/appMocks";
import WorkspaceHost from "./__tests__/WorkspaceHost.svelte";
import CodeBlock from "./CodeBlock.svelte";
import ScrapyardDiagnostics from "./ScrapyardDiagnostics.svelte";

afterEach(() => vi.unstubAllGlobals());

it("[fleet.web] joins live IDE nodes to known conversations and clears stale results without losing drafts", async () => {
	const size = [innerWidth, innerHeight] as const;
	const first = crypto.randomUUID();
	const second = crypto.randomUUID();
	const remote = {
		key: crypto.randomUUID(),
		location: "remote",
		tools: ["diagnostics", "patch"],
		languages: ["python"],
		latencyMs: 18,
		active: "diagnostics",
		last: { tool: "diagnostics", outcome: "succeeded", ms: 52 },
	};
	const local = {
		key: crypto.randomUUID(),
		location: "local",
		tools: ["diagnostics", "navigation"],
		languages: ["typescript"],
		latencyMs: 8,
		active: null,
		last: { tool: "navigation", outcome: "failed", ms: 92 },
	};
	const presence = { viewers: 2, remoteViewers: 1, node: "remote", pool: [remote, local] };
	const fleet = [
		{ sessionId: second, presence },
		{ sessionId: first, presence: { viewers: 1, remoteViewers: 0, node: null } },
		{
			sessionId: crypto.randomUUID(),
			presence: {
				viewers: 1,
				remoteViewers: 0,
				node: "local",
				pool: [{ ...local, languages: ["ruby"] }],
			},
		},
	];
	let empty = true;
	const requests: AbortSignal[] = [];
	let failed = false;
	const delayed = Promise.withResolvers<Response>();
	let slow = false;
	const wrong: string[] = [];
	vi.stubGlobal(
		"EventSource",
		class {
			onmessage?: (event: MessageEvent) => void;
			constructor(url: string) {
				if (url.endsWith(second))
					queueMicrotask(() =>
						this.onmessage?.(
							new MessageEvent("message", { data: JSON.stringify({ ide: presence }) }),
						),
					);
			}
			close() {}
		},
	);
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const path = String(input).replace("/workspaces/api/", "");
		if (init?.method && init.method !== "GET") wrong.push(path);
		if (path === "models") return Response.json({ data: [] });
		if (path === "workspace/projects/navigation") return Response.json([]);
		if (path === "sessions?approvals=counts")
			return Response.json(
				empty
					? []
					: [
							{
								id: first,
								title: "討論首頁",
								repoId: "",
								status: "RUNNING",
								updatedAt: Date.now(),
							},
							{
								id: second,
								title: "修正目錄同步",
								repoId: "catalog-api",
								status: "WAITING_APPROVAL",
								updatedAt: Date.now() - 10,
							},
						],
			);
		if (path === "workspace/nodes" && init?.signal) {
			requests.push(init.signal);
			if (slow) return delayed.promise;
			if (failed) return Response.json({ error: "hidden-server-failure" }, { status: 503 });
			return Response.json({ sessions: empty ? [] : fleet });
		}
		if (path.endsWith("/messages"))
			return Response.json({
				messages: [{ seq: 1, payload: { role: "user", content: "請整理開發計畫" } }],
				more: false,
			});
		if (path === `sessions/${second}/task-route`)
			return Response.json({
				sessionId: second,
				objective: "修正目錄同步",
				steps: [],
				workflowMode: "PLAN",
				status: "WAITING_APPROVAL",
			});
		if (path === `sessions/${second}/workbench`)
			return Response.json({
				controls: {},
				queue: [],
				approvals: [],
				goals: null,
				goalVerifiers: [],
				proposals: [],
			});
		if (path === `sessions/${second}/checkpoints`) return Response.json([]);
		wrong.push(path);
		throw Error("Unexpected request");
	});
	state.data = { publicIdeUrl: "wss://edge.example/v1/ws" };
	const open = page.getByRole("button", { name: "IDE 節點中心", exact: true });
	const dialog = page.getByRole("dialog", { name: "IDE 節點中心" });
	const close = dialog.getByRole("button", { name: "關閉節點中心" });
	const search = dialog.getByRole("searchbox");
	const filter = dialog.getByRole("combobox", { name: "節點狀態" });
	const visit = dialog.getByRole("button", { name: "開啟對話 · 修正目錄同步" });
	try {
		await page.viewport(320, 568);
		const blank = await render(WorkspaceHost);
		await expect.element(open).toBeVisible();
		expect(requests).toHaveLength(0);
		await open.click();
		await expect.element(dialog.getByText(/目前沒有 IDE 連線/)).toBeVisible();
		await close.click();
		await expect.element(dialog).not.toBeInTheDocument();
		await blank.unmount();
		empty = false;
		await page.viewport(1360, 900);
		render(WorkspaceHost);
		const draft = page.getByPlaceholder("輸入訊息…");
		await draft.fill("跨對話草稿");
		await open.click();
		await expect.element(visit).toBeVisible();
		await expect.element(dialog.getByText("等待核准")).toBeVisible();
		expect(dialog.element().textContent).not.toContain("ruby");
		expect(dialog.element().textContent).not.toContain(second);
		await page.viewport(320, 568);
		await expect.element(visit).toBeVisible();
		expect(dialog.element().scrollWidth).toBeLessThanOrEqual(320);
		await filter.selectOptions("busy");
		await expect.element(dialog.getByText("python")).toBeVisible();
		await expect.element(dialog.getByText("typescript")).not.toBeInTheDocument();
		await filter.selectOptions("attention");
		await expect.element(dialog.getByText("typescript")).toBeVisible();
		await filter.selectOptions("all");
		await search.fill("CATALOG-API 導覽");
		await expect.element(dialog.getByText("#2 本機 · " + local.key.slice(0, 6))).toBeVisible();
		expect(requests).toHaveLength(2);
		failed = true;
		window.dispatchEvent(new Event("online"));
		await expect.element(dialog.getByRole("alert")).toBeVisible();
		await expect.element(visit).not.toBeInTheDocument();
		expect(dialog.element().textContent).not.toContain("hidden-server-failure");
		await expect.element(search).toHaveFocus();
		failed = false;
		await dialog.getByRole("button", { name: "重新整理節點" }).click();
		await expect.element(search).toHaveValue("CATALOG-API 導覽");
		await visit.click();
		await expect.element(dialog).not.toBeInTheDocument();
		await expect
			.element(page.getByRole("button", { name: "IDE 節點與診斷" }))
			.toHaveAttribute("aria-expanded", "true");
		await expect
			.element(page.getByRole("list", { name: "工作樹節點" }))
			.toHaveTextContent("python");
		await open.click();
		await dialog.getByRole("button", { name: "開啟對話 · 討論首頁" }).click();
		await expect.element(draft).toHaveValue("跨對話草稿");
		slow = true;
		await open.click();
		await expect.element(dialog.getByText(/正在讀取/)).toBeVisible();
		await close.click();
		await expect.element(dialog).not.toBeInTheDocument();
		expect(requests.at(-1)?.aborted).toBe(true);
		delayed.resolve(Response.json({ sessions: fleet }));
		window.dispatchEvent(new Event("online"));
		expect(requests).toHaveLength(6);
		expect(wrong).toEqual([]);
	} finally {
		await page.viewport(...size);
	}
});

it("[handoff.presence] tracks only the active IDE presence and clears stale viewers on reconnect", async () => {
	const size = [innerWidth, innerHeight] as const;
	const first = crypto.randomUUID();
	const next = crypto.randomUUID();
	const feeds: Feed[] = [];
	class Feed {
		onmessage?: (event: MessageEvent) => void;
		onerror?: () => void;
		constructor() {
			feeds.push(this);
		}
		send(ide?: unknown) {
			this.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ ide }) }));
		}
		close() {}
	}
	const fetcher = vi.fn(async (input: RequestInfo | URL) => {
		const path = String(input).replace("/workspaces/api/", "");
		if (path === "models") return Response.json({ data: [] });
		if (path === "workspace/projects/navigation") return Response.json([]);
		if (path === "sessions?approvals=counts")
			return Response.json([
				{ id: first, title: "目前對話", repoId: "", updatedAt: Date.now() },
				{ id: next, title: "下一個對話", repoId: "", updatedAt: Date.now() - 10 },
			]);
		if (path.endsWith("/messages"))
			return Response.json({
				messages: [{ seq: 1, payload: { role: "user", content: "請整理開發計畫" } }],
				more: false,
			});
		throw Error("Unexpected request");
	});
	vi.stubGlobal("EventSource", Feed);
	vi.stubGlobal("fetch", fetcher);
	state.data = { publicIdeUrl: "wss://edge.example/v1/ws" };
	try {
		await page.viewport(1360, 900);
		render(WorkspaceHost);
		const draft = page.getByPlaceholder("輸入訊息…");
		const open = page.getByRole("link", { name: "在 VS Code 接續" });
		await expect.element(page.getByText("IDE 待同步")).toBeVisible();
		await draft.fill("尚未送出");
		expect(open.element().getAttribute("href")).toContain("&session=" + first);
		const requests = fetcher.mock.calls.length;
		const previous = feeds[0];
		previous.send({ viewers: 0, remoteViewers: 0, node: null });
		await expect.element(page.getByText("IDE 未連接")).toBeVisible();
		previous.send({ viewers: 1, remoteViewers: 0, node: null });
		await expect.element(page.getByText("本機 IDE 檢視對話中")).toBeVisible();
		previous.send({ viewers: 1, remoteViewers: 0, node: "local" });
		await expect.element(page.getByText("本機 IDE 已連接工作樹")).toBeVisible();
		previous.send({ viewers: 2, remoteViewers: 1, node: "remote" });
		await expect.element(page.getByText(/遠端 IDE 已連接工作樹/)).toBeVisible();
		previous.send({
			viewers: 2,
			remoteViewers: 1,
			node: "remote",
			pool: [
				{
					key: crypto.randomUUID(),
					location: "remote",
					tools: ["diagnostics", "patch"],
					languages: ["python"],
					active: null,
					latencyMs: 19,
					last: { tool: "diagnostics", outcome: "succeeded", ms: 77 },
				},
				{
					key: crypto.randomUUID(),
					location: "local",
					tools: ["diagnostics", "navigation", "refactor", "patch"],
					languages: ["typescript", "svelte"],
					active: "navigation",
					latencyMs: 11,
					last: null,
				},
			],
		});
		await expect.element(page.getByText(/本機與遠端 · 2 個 IDE 節點/)).toBeVisible();
		previous.send();
		await expect.element(page.getByText(/本機與遠端 · 2 個 IDE 節點/)).toBeVisible();
		await expect.element(draft).toHaveFocus();
		await expect.element(draft).toHaveValue("尚未送出");
		expect(fetcher.mock.calls.length).toBe(requests);
		const toggle = page.getByRole("button", { name: "IDE 節點與診斷" });
		await toggle.click();
		await expect.element(page.getByRole("button", { name: "執行診斷" })).toBeEnabled();
		await page.viewport(320, 568);
		await expect.element(open).toBeVisible();
		expect(
			Math.abs(
				open.element().getBoundingClientRect().top - toggle.element().getBoundingClientRect().top,
			),
		).toBeLessThan(6);
		await toggle.click();
		await expect.element(page.getByRole("link", { name: "在 Insiders 接續" })).toBeVisible();
		expect(document.body.scrollWidth).toBeLessThanOrEqual(320);
		await page.viewport(1360, 900);
		previous.onerror?.();
		await expect.element(page.getByText("IDE 狀態未知，連線中斷")).toBeVisible();
		previous.send();
		await expect.element(page.getByText("IDE 待同步")).toBeVisible();
		previous.send({ viewers: 1, remoteViewers: 1, node: null });
		await expect.element(page.getByText("遠端 IDE 檢視對話中")).toBeVisible();
		await page.getByRole("link", { name: "下一個對話" }).click();
		await expect.element(page.getByText("IDE 待同步")).toBeVisible();
		expect(open.element().getAttribute("href")).toContain("&session=" + next);
		previous.send({ viewers: 1, remoteViewers: 1, node: "remote" });
		previous.onerror?.();
		await expect.element(page.getByText("IDE 待同步")).toBeVisible();
		feeds[1].send({ viewers: 0, remoteViewers: 0, node: null });
		await expect.element(page.getByText("IDE 未連接")).toBeVisible();
	} finally {
		await page.viewport(...size);
	}
});

it("[chat.agent.activity] anchors live runs to the transcript and opens only the selected agent without writing", async () => {
	const size = [innerWidth, innerHeight] as const;
	const sessionId = crypto.randomUUID();
	const taskId = crypto.randomUUID();
	const [older, explorer, coder] = Array.from({ length: 3 }, () => crypto.randomUUID());
	const task = "修正程式碼區塊的換行計數";
	const now = Date.now();
	const route: TaskRoute = {
		sessionId,
		status: "RUNNING",
		workflowMode: "ACT",
		updatedAt: now,
		objective: task,
		steps: [
			{
				id: taskId,
				title: task,
				status: "IN_PROGRESS",
				verification: null,
				error: null,
				assignedRunId: coder,
				dependencies: [],
				attempt: 1,
			},
		],
		agentRuns: [older, explorer, coder].map((id, i) => ({
			id,
			sessionId,
			parentRunId: null,
			role: i === 2 ? "coder" : i === 1 ? "explorer" : "verifier",
			modelId: "local",
			status: i === 2 ? "running" : "completed",
			worktreePath: "/private-synthetic-directory",
			promptTokens: 120,
			cachedTokens: 24,
			completionTokens: 54,
			wallTimeMs: 2100,
			createdAt: now + i,
			leaseExpiresAt: null,
			lastHeartbeatAt: null,
		})),
		agentActivity: {
			omitted: 1,
			runs: [
				{ id: older, anchor: null, omitted: 0, events: [{ seq: 2, at: now, kind: "completed" }] },
				{
					id: explorer,
					anchor: 40,
					omitted: 0,
					focus: "tests",
					events: [{ seq: 41, at: now + 1, kind: "succeeded", tool: "filesystem.read_file" }],
				},
				{
					id: coder,
					anchor: 40,
					taskId,
					attempt: 1,
					omitted: 2,
					events: [
						{ seq: 43, at: now + 2, kind: "dispatched", sources: [explorer] },
						{ seq: 44, at: now + 2, kind: "guidance", count: 1 },
						{ seq: 46, at: now + 3, kind: "started", tool: "apply_patch" },
					],
				},
			],
		},
	};
	let feed: { onmessage?: (event: MessageEvent) => void };
	vi.stubGlobal(
		"EventSource",
		class {
			constructor() {
				feed = this;
			}
			onmessage?: (event: MessageEvent) => void;
			close() {}
		},
	);
	const update = (change: object) =>
		feed.onmessage?.(new MessageEvent("message", { data: JSON.stringify(change) }));
	let loaded = false;
	const writes: string[] = [];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		if (init?.method && init.method !== "GET") writes.push(init.method);
		switch (String(input).replace("/workspaces/api/", "")) {
			case "models":
				return Response.json({ data: [] });
			case "sessions?approvals=counts":
				return Response.json([
					{ id: sessionId, repoId: "demo", title: "程式碼行數", updatedAt: now },
				]);
			case `sessions/${sessionId}/task-route`:
				return Response.json(route);
			case `sessions/${sessionId}/checkpoints`:
				return Response.json([]);
			case `sessions/${sessionId}/workbench`:
				return Response.json({ controls: { paused: false }, approvals: [] });
			case `sessions/${sessionId}/messages`:
				return Response.json({
					messages: loaded
						? [
								{ seq: 40, payload: { role: "user", content: "請檢查行數計算。" } },
								{ seq: 60, payload: { role: "assistant", content: "已重現換行問題。" } },
							]
						: [],
					more: false,
				});
			default:
				throw new Error("Unexpected activity request");
		}
	});
	try {
		await page.viewport(1280, 850);
		render(WorkspaceHost);
		const find = (id: string) => {
			const button = document.querySelector<HTMLButtonElement>(`[data-agent-open="${id}"]`);
			assert.isOk(button);
			return button;
		};
		await vi.waitFor(() => expect(find(coder)).toBeVisible());
		const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
		await draft.fill("請保留這行草稿");
		loaded = true;
		update({ messages: true });
		const before = page.getByText("請檢查行數計算。", { exact: true });
		const after = page.getByText("已重現換行問題。", { exact: true });
		await expect.element(after).toBeVisible();
		await expect.element(draft).toHaveFocus();
		const group = find(coder).closest<HTMLElement>("[data-agent-group]");
		assert.isOk(group);
		expect(group).toBe(find(explorer).closest("[data-agent-group]"));
		const follows = (a: Element, b: Element) =>
			expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		follows(find(older), before.element());
		follows(before.element(), group);
		follows(group, after.element());
		const toggleButton = group.querySelector<HTMLButtonElement>("[data-agent-toggle]");
		assert.isOk(toggleButton);
		const toggle = page.elementLocator(toggleButton);
		const open = page.elementLocator(find(coder));
		await toggle.click();
		expect(find(coder)).not.toBeVisible();
		await toggle.click();
		await expect.element(open).toHaveTextContent(task);
		expect(group).toHaveTextContent(/探索者 1 的摘要/);
		expect(group).toHaveTextContent(/收到 1 則預排指引/);
		find(coder).focus();
		await userEvent.keyboard("{Enter}");
		const dialog = page.getByRole("dialog", { name: /實作者/ });
		await expect.element(dialog).toHaveTextContent(task);
		const details = dialog.element();
		expect(details.getAttribute("data-agent-detail")).toBe(coder);
		expect(details.textContent).not.toContain("private-synthetic-directory");
		expect(details.querySelector("[data-agent-usage]")).toBeTruthy();
		expect(details.querySelector("[data-agent-verdict]")).toBeTruthy();
		expect(details).toHaveTextContent(/2 筆較早的事件/);
		expect(details).toHaveTextContent(/apply_patch/);
		const events = () =>
			Array.from(details.querySelectorAll("[data-agent-event]"), (el) =>
				el.getAttribute("data-agent-event"),
			);
		expect(events()).toEqual(["43", "44", "46"]);
		assert.isOk(route.agentActivity);
		route.agentActivity.runs[2].events.push({
			seq: 49,
			at: now + 4,
			kind: "succeeded",
			tool: "apply_patch",
		});
		update({ route: true });
		await vi.waitFor(() => expect(events()).toEqual(["43", "44", "46", "49"]));
		await userEvent.keyboard("{Escape}");
		await expect.element(dialog).not.toBeInTheDocument();
		await expect.element(open).toHaveFocus();
		for (const [width, height, agent, seq] of [
			[390, 844, coder, "43"],
			[320, 568, explorer, "41"],
		] as const) {
			await page.viewport(width, height);
			const source = find(agent);
			await page.elementLocator(source).click();
			const selected = page.getByRole("dialog");
			await expect.element(selected).toHaveAttribute("data-agent-detail", agent);
			const entry = selected.element().querySelector("[data-agent-event]");
			expect(entry?.getAttribute("data-agent-event")).toBe(seq);
			for (const el of [group, selected.element()])
				expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth + 1);
			await page.getByRole("button", { name: "返回主對話" }).click();
			await vi.waitFor(() => expect(source).toHaveFocus());
		}
		await expect.element(draft).toHaveValue("請保留這行草稿");
		expect(writes).toEqual([]);
	} finally {
		await page.viewport(...size);
	}
});

it("[glimmer.entry] opens progress from chat or commands without polling, losing the draft or overlapping controls", async () => {
	const size = [innerWidth, innerHeight] as const;
	let feed: { onmessage?: (event: MessageEvent) => void };
	const notify = (improvementAvailable: boolean) =>
		feed.onmessage?.(
			new MessageEvent("message", { data: JSON.stringify({ improvementAvailable }) }),
		);
	let requests = 0;
	vi.stubGlobal(
		"EventSource",
		class {
			onmessage?: (event: MessageEvent) => void;
			constructor() {
				feed = this;
			}
			close() {}
		},
	);
	vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
		switch (String(input).replace("/workspaces/api/", "")) {
			case "models":
				return Response.json({ data: [] });
			case "sessions?approvals=counts":
				return Response.json([{ id: "chat", title: "Draft", repoId: "", updatedAt: Date.now() }]);
			case "sessions/chat/messages":
				return Response.json({
					messages: [
						{ seq: 1, payload: { role: "user", content: "Plan" } },
						{ seq: 2, payload: { role: "assistant", content: "Draft" } },
					],
					more: false,
				});
			case "workspace/tasks":
				requests++;
				return Response.json({
					tasks: [],
					groups: [],
					improvement: {
						checked: Date.now(),
						state: "running",
						total: 0,
						proposals: 0,
						controls: 0,
						directions: [],
						runs: [],
					},
				});
			default:
				throw new Error(`Unexpected request ${input}`);
		}
	});
	try {
		render(WorkspaceHost);
		const button = (name: string) => page.getByRole("button", { name, exact: true });
		const entry = button("開啟 Glimmer 進度");
		const draft = page.getByPlaceholder("輸入訊息…");
		await expect.element(button("轉為專案")).toBeEnabled();
		await draft.fill("尚未送出");
		await expect.element(entry).not.toBeInTheDocument();
		notify(true);
		await expect.element(entry).toBeVisible();
		await expect.element(draft).toHaveFocus();
		expect(requests).toBe(0);
		const checkProgress = async () => {
			await vi.waitFor(() =>
				expect(document.querySelector("details.improvement[open]")).toBeTruthy(),
			);
			await button("關閉收件匣").click();
			await expect.element(button("關閉收件匣")).not.toBeInTheDocument();
			await expect.element(draft).toHaveValue("尚未送出");
		};
		for (const [width, height] of [
			[1360, 900],
			[390, 844],
			[320, 568],
		] as const) {
			await page.viewport(width, height);
			const bounds = entry.element().getBoundingClientRect();
			expect(bounds.bottom).toBeLessThanOrEqual(innerHeight);
			expect(bounds.left).toBeGreaterThanOrEqual(
				button("更多對話工具").element().getBoundingClientRect().right,
			);
			const send = button(chatLabels.send).element().getBoundingClientRect();
			expect(send.left - bounds.right).toBeGreaterThanOrEqual(2);
			await entry.click();
			await checkProgress();
		}
		await button(chatLabels.taskCenter).click();
		await vi.waitFor(() =>
			expect(document.querySelector("details.improvement:not([open])")).toBeTruthy(),
		);
		await button("關閉收件匣").click();
		await button("快速操作").click();
		const search = page.getByRole("combobox", { name: "搜尋快速操作" });
		await search.fill("專案管理");
		await expect.element(page.getByRole("option")).toHaveTextContent(chatLabels.projects);
		await search.fill("組裝");
		await expect.element(page.getByRole("option")).toHaveTextContent("Agent 組裝圖");
		await search.fill("外掛");
		await expect.element(page.getByRole("option")).toHaveTextContent("外掛");
		await search.fill("glimmer");
		await expect.element(page.getByRole("option")).toHaveTextContent("Glimmer 自主改進進度");
		await page.getByRole("option").click();
		await checkProgress();
		expect(requests).toBe(5);
		notify(false);
		await expect.element(entry).not.toBeInTheDocument();
	} finally {
		await page.viewport(...size);
	}
});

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

it("[chat.fences] opens a Harness reply and copies every original code body through the Web Markdown renderer", async () => {
	const size = [innerWidth, innerHeight] as const;
	const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
	vi.stubGlobal(
		"EventSource",
		class {
			close() {}
		},
	);
	vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
		switch (String(input).replace("/workspaces/api/", "")) {
			case "models":
				return Response.json({ data: [] });
			case "sessions?approvals=counts":
				return Response.json([
					{ id: "fences", title: "程式碼檢視", repoId: "", updatedAt: Date.now() },
				]);
			case "sessions/fences/messages":
				return Response.json({
					messages: [{ seq: 1, payload: { role: "assistant", content: fencedReply } }],
					more: false,
				});
			default:
				throw new Error(`Unexpected request ${input}`);
		}
	});
	try {
		await page.viewport(1024, 1150);
		render(WorkspaceHost);
		const blocks = () => [
			...document.querySelectorAll('[data-message-role="assistant"] .sy-code-label'),
		];
		await vi.waitFor(() => expect(blocks()).toHaveLength(fencedExamples.length), { timeout: 5000 });
		for (const [index, [caption, original]] of fencedExamples.entries()) {
			const label = page.getByRole("button", { name: caption, exact: true });
			await expect.element(label).toBeVisible();
			const block = label.element().parentElement?.parentElement;
			const source = block?.querySelector("pre code");
			expect(source?.textContent).toBe(original.replace(/\r\n?/g, "\n"));
			expect(source?.querySelector("em")).toBeNull();
			const copy = block?.querySelector<HTMLButtonElement>('button[title="Copy to clipboard"]');
			if (!copy) throw new Error("Missing code copy button");
			await page.elementLocator(copy).click();
			expect(write).toHaveBeenNthCalledWith(index + 1, original);
		}
		expect(write).toHaveBeenCalledTimes(fencedExamples.length);
		// HTTP workspaces use the copy event. A textarea alone would change CR into LF.
		vi.stubGlobal("isSecureContext", false);
		const copied: string[] = [];
		const legacy = vi.spyOn(document, "execCommand").mockImplementation((command) => {
			const target = document.activeElement;
			if (command !== "copy" || !(target instanceof HTMLTextAreaElement)) return false;
			const clipboardData = new DataTransfer();
			const event = new ClipboardEvent("copy", { clipboardData, cancelable: true });
			target.dispatchEvent(event);
			copied.push(event.defaultPrevented ? clipboardData.getData("text/plain") : target.value);
			return true;
		});
		try {
			const copy = document.querySelector<HTMLButtonElement>(
				'[data-message-role="assistant"] .sy-code-label + div button[title="Copy to clipboard"]',
			);
			if (!copy) throw new Error("Missing legacy copy button");
			await page.elementLocator(copy).click();
			expect(copied).toEqual([fencedExamples[0][1]]);
		} finally {
			legacy.mockRestore();
		}
	} finally {
		write.mockRestore();
		await page.viewport(...size);
	}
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
