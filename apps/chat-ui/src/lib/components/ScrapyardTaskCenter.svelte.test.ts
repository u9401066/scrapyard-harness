// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import WorkspaceHost from "./__tests__/WorkspaceHost.svelte";

const button = (name: string | RegExp) =>
	page.getByRole("button", { name, exact: typeof name === "string" });
const desktop = [innerWidth, innerHeight] as const;
afterEach(async () => {
	vi.unstubAllGlobals();
	await page.viewport(...desktop);
});
function setup(pinned = false, archived = false, improvement?: object) {
	const board: {
		projects: object[];
		items: { members: { repoId: string; environments?: object[] }[] }[];
	} = { projects: [], items: [] };
	const submissions: Record<string, string>[] = [];
	const groups = [
		{
			id: "one",
			name: "商店",
			base: "upstream",
			repoIds: ["api", "web"],
			version: 2,
			...(pinned
				? { pins: ["api", "web"].map((repoId) => ({ repoId, sha: "b".repeat(40) })) }
				: {}),
		},
	];
	const projects = ["api", "web"].map((repoId) => ({
		repoId,
		head: "a".repeat(40),
		remoteHead: "b".repeat(40),
		remoteSetup: [repoId === "api" ? "npm ci" : "pnpm install --frozen-lockfile"],
		branch: "main",
		upstream: "origin/main",
	}));
	const tasks = ["api", "web", "other"].map((repoId, i) => ({
		repoId,
		id: "id" + i,
		archived: archived && i !== 1,
		state: archived && i === 2 ? "IDLE" : i ? "IN_PROGRESS" : "BLOCKED",

		decisions: 0,
		title: ["金流相容", "訂單流程", "搜尋"][i],
		done: 0,
		total: 2,
		updatedAt: Date.now(),
		checkpoints: 0,
		step: "檢查回應",
		attention: !i,
	}));
	const sessions = [
		{ id: "first", title: "起始對話", repoId: "", updatedAt: Date.now() },
		...tasks,
	];
	let feed: { onmessage?: (msg: { data: string }) => void } = {};
	let reject = true;
	vi.stubGlobal(
		"EventSource",
		class {
			onmessage?: (msg: { data: string }) => void;
			constructor() {
				feed = this;
			}
			close() {}
		},
	);
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const path = String(input).replace("/workspaces/api/", "");
		if (path === "workspace/recipes") {
			const req = JSON.parse(String(init?.body));
			return Response.json({
				sessionId: req.sessionId,
				revision: "a".repeat(64),
				catalog: "b".repeat(64),
				controls: [],
				roles: [{ name: "coder", tools: ["apply_patch"] }],
				minimalTools: [],
				items: [],
				current: {
					minimal: false,
					disabled: [],
					strategy: "inherit",
					profile: "balanced",
					editor: "auto",
				},
				execution: {
					editable: true,
					strongAvailable: false,
					roles: [{ agent: "coder", route: "coder", fallback: true }],
					current: req.execution ?? { profile: "inherit", strong: false },
				},
			});
		}
		if (path === "workspace/projects/github") {
			const req = JSON.parse(String(init?.body));
			if (req.action === "status") return Response.json({ status: "idle" });
			if (req.action === "begin")
				return Response.json({
					status: "pending",
					code: "TEST-ABCD",
					expires: Date.now() + 900000,
					wait: 1,
				});
			const preview = {
				url: req.url,
				state: "open",
				title: "Issue title",
				checkedAt: Date.now(),
				proof: crypto.randomUUID(),
			};
			if (req.action === "share") {
				Object.assign(board.items[0]!, {
					github: [{ url: req.url, state: "open", checkedAt: Date.now() }],
				});
			}
			return Response.json({
				status: "connected",
				expires: Date.now() + 360000,
				...(req.action === "preview" ? { preview } : {}),
			});
		}
		if (path === "workspace/projects/work") {
			const body = JSON.parse(String(init?.body));
			if (body.action === "project") board.projects.push(body);
			if (body.action === "create") board.items.push(body);
			if (body.action === "start")
				Object.assign(board.items[0]!.members[0]!, { sessionId: crypto.randomUUID() });
			if (body.action === "environment") {
				const member = board.items[0]!.members.find((m) => m.repoId === body.repoId)!;
				member.environments = [
					{ ...body, version: 1, image: "node@sha256:0000000000", receipt: null },
				];
			}
			return Response.json(board);
		}
		if (path === "models") return Response.json({ data: [] });
		if (path === "sessions?approvals=counts") return Response.json(sessions);
		if (path.endsWith("/messages")) return Response.json({ messages: [], more: false });
		if (path === "workspace/tasks" && init?.method === "POST") {
			const body = JSON.parse(String(init.body));
			submissions.push(body);
			if (body.repoId === "web" && reject) {
				reject = false;
				return Response.json({ error: "規劃工作已滿" }, { status: 409 });
			}
			return Response.json({ id: "new-" + body.repoId }, { status: 202 });
		}
		if (path === "workspace/tasks") return Response.json({ tasks, groups, improvement });
		if (path === "workspace/projects") return Response.json({ projects, groups });
		if (path.endsWith("task-route"))
			return Response.json({ workflowMode: "ACT", status: "RUNNING", steps: [], agentRuns: [] });
		if (path.endsWith("checkpoints")) return Response.json([]);
		if (path.endsWith("workbench"))
			return Response.json({
				controls: { paused: false },
				approvals: [],
				queue: [],
				goals: [],
				proposals: [],
				nodes: 0,
			});
		throw new Error(path);
	});
	render(WorkspaceHost);
	return {
		submissions,
		update() {
			tasks[1]!.step = "檢查回傳格式";
			feed.onmessage?.({ data: JSON.stringify({ tasks: true }) });
		},
	};
}
it("[hub.web] filters by group and attention, refreshes a different session and returns to the original draft", async () => {
	await page.viewport(1080, 800);
	const { update } = setup();
	const draft = page.getByPlaceholder("輸入訊息…");
	await draft.fill("原始草稿");
	await button("收件匣").click();
	await page.getByLabelText("篩選儲存庫或群組").selectOptions("g:one");
	await expect.element(button("搜尋")).not.toBeInTheDocument();
	await button(/^待處理/).click();
	await expect.element(button("訂單流程")).not.toBeInTheDocument();
	await button(/^全部/).click();
	const input = page.getByRole("searchbox", { name: "搜尋任務" });
	await input.fill("訂單");
	update();
	await expect.element(page.getByText("檢查回傳格式")).toBeVisible();
	await expect.element(input).toHaveValue("訂單");
	await button("看板").click();
	await expect.element(page.getByRole("heading", { name: "任務看板" })).toBeVisible();
	await page.getByRole("link", { name: "起始對話" }).click();
	await expect.element(draft).toHaveValue("原始草稿");
});
it("[hub.group] previews pinned group versions on mobile and retries only unacknowledged plans with their original keys", async () => {
	await page.viewport(360, 740);
	const { submissions } = setup();
	await page.getByPlaceholder("輸入訊息…").fill("保留這一行");
	await button("收件匣").click();
	await button("快速規劃").click();
	await page.getByRole("combobox", { name: "儲存庫或群組", exact: true }).selectOptions("g:one");
	await page.getByPlaceholder(/例如，找出登入/).fill("整合結帳");
	const dialog = page.getByRole("dialog").element();
	expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
	expect(submissions).toHaveLength(0);
	await button("送出 2 筆規劃").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("規劃工作已滿");
	await button("重試未受理項目").click();
	await expect.element(page.getByText(/已送出 2 筆規劃/)).toBeVisible();
	expect(submissions.map((r) => r.repoId)).toEqual(["api", "web", "web"]);
	expect(submissions[1]).toEqual(submissions[2]);
	expect(submissions[0]).toMatchObject({
		base: "upstream",
		sha: "b".repeat(40),
		objective: "整合結帳",
	});
	expect(submissions[0]!.requestId).not.toBe(submissions[1]!.requestId);
	await button("關閉收件匣").click();
	await expect.element(page.getByPlaceholder("輸入訊息…")).toHaveValue("保留這一行");
});

it("[environment.plan] uses the saved template and only adds each project's own build steps on request", async () => {
	const { submissions } = setup(true);
	await button("收件匣").click();
	await button("快速規劃").click();
	const group = page.getByRole("combobox", { name: "儲存庫或群組", exact: true });
	await group.selectOptions("g:one");
	const steps = page.getByLabelText("將各庫建置與驗證步驟加入規劃");
	await steps.click();
	await group.selectOptions("r:api");
	await group.selectOptions("g:one");
	await expect.element(steps).not.toBeChecked();
	await steps.click();
	await page.getByPlaceholder(/例如，找出登入/).fill("驗證建置");
	await button("送出 2 筆規劃").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("規劃工作已滿");
	expect(submissions).toHaveLength(2);
	expect(submissions[0]).toMatchObject({
		template: { id: "one", version: 2 },
		objective: expect.stringContaining("npm ci"),
	});
	expect(submissions[0]?.objective).not.toContain("pnpm");
	expect(submissions[1]?.objective).toContain("pnpm install");
	expect(submissions[1]?.objective).not.toContain("npm ci");
});

it("[work.ui] saves a multi-repository work item without submitting a plan", async () => {
	await page.viewport(375, 812);
	const { submissions } = setup();
	await button("收件匣").click();
	await button("專案工作").click();
	await page.getByLabelText("專案名稱").fill("測試商店");
	await page.getByRole("checkbox", { name: /api/ }).click();
	await page.getByRole("checkbox", { name: /web/ }).click();
	await button("建立專案").click();
	await button("新增工作項目").click();
	await page.getByLabelText("工作目標").fill("處理逾時");
	await page.getByLabelText("驗收條件").fill("雙端通過");
	await page.getByLabelText("web 僅供比對").click();
	await button("儲存工作").click();
	await expect.element(page.getByText("僅供比對", { exact: true })).toBeVisible();
	await expect.element(page.getByText("處理逾時")).toBeVisible();
	await expect.element(page.getByText(/驗收.*雙端通過/)).toBeVisible();
	await expect.element(button("送出規劃").first()).toBeEnabled();
	await page
		.getByText(/驗證環境 · 尚未設定/)
		.first()
		.click();
	await page.getByLabelText("驗證方式").first().selectOptions("test");
	await button("儲存環境版本").click();
	await expect.element(page.getByText("測試 · 90 秒", { exact: true })).toBeVisible();
	expect(submissions).toEqual([]);
});
it("[work.order] waits for the lead before the other repository can be planned", async () => {
	setup();
	await button("收件匣").click();
	await button("專案工作").click();
	await page.getByLabelText("專案名稱").fill("交付");
	for (const name of [/api/, /web/]) await page.getByRole("checkbox", { name }).click();
	await button("建立專案").click();
	await button("新增工作項目").click();
	await page.getByLabelText("工作目標").fill("API v2");
	await page.getByLabelText("驗收條件").fill("check");
	await page.getByLabelText("交付順序").selectOptions("api");
	await button("儲存工作").click();
	await expect.element(page.getByText(/先交付 api/)).toBeVisible();
	await button("已驗收 0").click();
	await expect.element(page.getByText("沒有符合條件的工作。")).toBeVisible();
	await button("未驗收 1").click();
	const search = page.getByRole("searchbox", { name: "搜尋專案工作" });
	await search.fill("nothing");
	await expect.element(page.getByText("沒有符合條件的工作。")).toBeVisible();
	await search.fill("API");
	await expect.element(button("送出規劃").first()).toBeEnabled();
	await expect.element(button("送出規劃").last()).toBeDisabled();
});
it("[work.device] previews and explicitly shares a GitHub issue after pairing", async () => {
	setup();
	await button("收件匣").click();
	await button("專案工作").click();
	await page.getByLabelText("專案名稱").fill("服務");
	await page.getByRole("checkbox", { name: /api/ }).click();
	await button("建立專案").click();
	await button("新增工作項目").click();
	await page.getByLabelText("工作目標").fill("API v2");
	await page.getByLabelText("驗收條件").fill("check");
	await button("儲存工作").click();
	await page.getByText(/GitHub · 0 筆連結/).click();
	await button("連結 GitHub App").click();
	await expect.element(page.getByText("TEST-ABCD")).toBeVisible();
	await page.getByLabelText("Issue 或 PR 網址").fill("https://github.com/sample/api/issues/2");
	await button("預覽連結").click();
	await expect.element(page.getByText(/Issue title/)).toBeVisible();
	await button("確認分享連結與狀態").click();
	await expect.element(page.getByText(/GitHub · 1 筆連結/)).toBeVisible();
	await expect.element(page.getByText(/Issue title/)).not.toBeInTheDocument();
});
it("[work.agent] previews a work member’s role limits before saving an execution strategy", async () => {
	setup();
	await button("收件匣").click();
	await button("專案工作").click();
	await page.getByLabelText("專案名稱").fill("服務");
	await page.getByRole("checkbox", { name: /api/ }).click();
	await button("建立專案").click();
	await button("新增工作項目").click();
	await page.getByLabelText("工作目標").fill("測試");
	await page.getByLabelText("驗收條件").fill("check");
	await button("儲存工作").click();
	await button("送出規劃").click();
	await page.getByText("Agent 組裝", { exact: true }).click();
	await page.getByLabelText("執行與驗證").selectOptions("fast");
	await expect.element(page.getByText(/1 → 1 工具/)).toBeVisible();
	await expect.element(page.getByRole("checkbox", { name: /coder_strong/ })).toBeDisabled();
	await button("確認儲存組裝").click();
	await expect.element(page.getByText(/仍須核准計畫/)).toBeVisible();
	await expect.element(page.getByLabelText("執行與驗證")).toHaveValue("fast");
});
it("[hub.archived] keeps outstanding decisions visible when archived work is hidden", async () => {
	await page.viewport(360, 780);
	setup(false, true);
	await button("收件匣").click();
	await expect.element(button("金流相容")).toBeVisible();
	await expect.element(button("搜尋")).not.toBeInTheDocument();
	await button("包含已封存").click();
	await expect.element(button("搜尋")).toBeVisible();
	await button("隱藏已封存").click();
	await expect.element(button("搜尋")).not.toBeInTheDocument();
	await expect.element(button("專案工作")).toBeVisible();
	const dialog = page.getByRole("dialog", { name: "收件匣" }).element();
	expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth + 1);
});

it("[desk.nav] returns from the repository manager to an unsaved project without starting work", async () => {
	await page.viewport(1280, 800);
	const { submissions } = setup();
	await button("專案").click();
	const name = page.getByLabelText("專案名稱");
	await name.fill("暫存商店");
	await page.getByRole("checkbox", { name: /api/ }).click();
	await page
		.getByRole("dialog", { name: "專案工作" })
		.getByRole("button", { name: "儲存庫管理" })
		.click();
	await button("關閉儲存庫管理").click();
	await expect.element(name).toHaveValue("暫存商店");
	await expect.element(page.getByRole("checkbox", { name: /api/ })).toBeChecked();
	expect(submissions).toEqual([]);
});

it("[improvement.web] keeps the worker detail open across progress updates on phone and desktop", async () => {
	await page.viewport(1080, 800);
	const status = {
		checked: Date.now(),
		state: "running",
		total: 8,
		proposals: 2,
		controls: 1,
		directions: [{ area: "editing", proposals: 2, readyForTests: 1, verified: 0 }],
		runs: [
			{
				started: Date.now(),
				ended: null,
				area: "editing",
				kind: "draft",
				stage: "inspect",
				status: "running",
				task: "IN_PROGRESS",
				roles: ["coder", "verifier"],
				turns: [
					{ role: "coder", phase: "tool", tokens: 975, ms: 420, tools: ["coder.apply_patch"] },
					{ role: "verifier", phase: "request", tokens: 0, ms: 0, tools: [] },
				],
				tools: ["coder.apply_patch", "verifier.git.diff"],
				requests: 3,
				tokens: 1502,
				cache: 80,
				truncated: 0,
				ms: 600,
				toolErrors: 0,
				syntax: true,
				boundary: true,
				behavior: false,
			},
		],
	};
	const { update } = setup(false, false, status);
	const draft = page.getByPlaceholder("輸入訊息…");
	await draft.fill("keep my draft");
	await button("收件匣").click();
	await page.getByText("Glimmer", { exact: true }).click();
	await page.getByText("程式編輯 · 候選修改").click();
	await expect.element(page.getByText(/行為測試未執行/)).toBeVisible();
	await page.viewport(390, 844);
	status.state = "paused";
	status.runs[0]!.tokens = 2345;
	update();
	await expect.element(page.getByText(/2,345 tokens/)).toBeVisible();
	await expect.element(page.getByText(/coder\.apply_patch/)).toBeVisible();
	await expect.element(page.getByText(/#2 verifier · 等待模型/)).toBeVisible();
	const panel = document.querySelector("details.improvement");
	expect(panel?.hasAttribute("open")).toBe(true);
	expect(panel!.scrollWidth).toBeLessThanOrEqual(panel!.clientWidth + 1);
	await button("關閉收件匣").click();
	await expect.element(draft).toHaveValue("keep my draft");
});
