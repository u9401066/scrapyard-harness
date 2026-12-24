// SPDX-License-Identifier: Apache-2.0
import { presentImprovement } from "@scrapyard/client/presentation";
import {
	type ImprovementProgress,
	type ImprovementRun,
	type WorkBoard,
	workRequestSchema,
} from "@scrapyard/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import { improvementFixture } from "../../../../../packages/client/tests/improvement-fixture";
import WorkspaceHost from "./__tests__/WorkspaceHost.svelte";
import TaskCenter from "./ScrapyardTaskCenter.svelte";

const button = (name: string | RegExp) =>
	page.getByRole("button", { name, exact: typeof name === "string" });
const desktop = [innerWidth, innerHeight] as const;
afterEach(async () => {
	vi.unstubAllGlobals();
	await page.viewport(...desktop);
});
function setup(pinned = false, archived = false, improvement?: object) {
	const board: {
		projects: WorkBoard["projects"];
		items: {
			projectId: string;
			members: { repoId: string; sessionId?: string; environments?: object[] }[];
		}[];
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
		if (path === "workspace/projects/navigation")
			return Response.json(
				board.projects.map(({ id, name, repoIds }) => ({
					id,
					name,
					repoIds,
					sessionIds: board.items
						.filter((item) => item.projectId === id)
						.flatMap((item) => item.members.flatMap((m) => m.sessionId ?? [])),
				})),
			);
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

it("[projects.hub] preserves selections across sources, locks working repositories and edits only the chosen project", async () => {
	await page.viewport(1280, 850);
	const id = crypto.randomUUID();
	const fullId = crypto.randomUUID();
	const sha = "a".repeat(40);
	const full = Array.from({ length: 20 }, (_, i) => `library-${i}`);
	const board: WorkBoard = {
		projects: [
			{ id: fullId, name: "共用程式庫", repoIds: full },
			{ id, name: "商店", repoIds: ["api", "shop"] },
			{ id: "invalid", name: "異常識別碼", repoIds: ["mirror"] },
		],
		items: [
			{
				id: crypto.randomUUID(),
				projectId: id,
				objective: "處理付款逾時",
				acceptance: "重送只扣一次款",
				members: [
					{
						repoId: "api",
						sha,
						base: "head",
						referenceOnly: false,
						sessionId: null,
						environments: [],
						review: null,
					},
				],
				leadRepoId: null,
				revision: null,
				accepted: false,
				github: [],
				createdAt: Date.now(),
			},
		],
	};
	const repo = (repoId: string, provider?: string, source?: string) => ({
		repoId,
		provider,
		source,
		branch: "main",
		head: sha,
	});
	const projects = [
		repo("api"),
		repo("shop", "github", "store/shop"),
		repo("metrics", "gitlab", "observability/metrics"),
		repo("mirror", "other"),
		...full.map((name) => repo(name)),
	];
	const writes: object[] = [];
	let reads = 0;
	const onprojects = vi.fn();
	const props = {
		initialProjects: true,
		selectedProject: id,
		revision: 0,
		catalogRevision: 0,
		sid: "",
		live: "",
		onvisit: vi.fn(),
		onclose: vi.fn(),
		onprojects,
		api: async <T>(path: string, body?: object) => {
			if (path === "workspace/tasks") return { tasks: [], groups: [] } as T;
			if (path === "workspace/projects") {
				reads++;
				return structuredClone({ projects, groups: [] }) as T;
			}
			if (path !== "workspace/projects/work") throw Error("Unexpected request");
			const request = workRequestSchema.parse(body);
			if (request.action === "updateProject") {
				writes.push(request);
				board.projects[1] = { id: request.id, name: request.name, repoIds: request.repoIds };
			} else if (request.action !== "read") throw Error("Unexpected work mutation");
			return structuredClone(board) as T;
		},
	};
	const host = await render(TaskCenter, props);
	const check = (name: RegExp) => page.getByRole("checkbox", { name });
	const name = page.getByLabelText("專案名稱");
	await expect.element(page.getByText("處理付款逾時")).toBeVisible();
	const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
	const original = location.href;
	const previous = history.state;
	try {
		for (const path of ["/orca", "/workspaces"]) {
			history.replaceState(null, "", `${path}?session=example&view=private#draft`);
			await button("複製專案連結").click();
			expect(write).toHaveBeenLastCalledWith(
				`${location.origin}${path}?view=projects&project=${id}`,
			);
		}
		write.mockRejectedValueOnce(new Error("clipboard unavailable"));
		await button("複製專案連結").click();
		await expect.element(page.getByRole("alert")).toHaveTextContent(/剪貼簿權限/);
		await button("異常識別碼").click();
		await button("複製專案連結").click();
		await expect.element(page.getByRole("alert")).toHaveTextContent(/無法辨識/);
		expect(write).toHaveBeenCalledTimes(3);
		await button("商店").click();
	} finally {
		history.replaceState(previous, "", original);
		write.mockRestore();
	}
	await button("編輯專案").click();
	await button("加入儲存庫").click();
	expect(onprojects).toHaveBeenCalledWith("local");
	await name.fill("結帳平台");
	await expect.element(check(/api/)).toBeDisabled();
	await expect.element(check(/api/)).toBeChecked();
	await check(/shop/).click();
	await check(/全選搜尋結果/).click();
	await expect.element(page.getByRole("status")).toHaveTextContent(/最多 20/);
	await expect.element(check(/全選搜尋結果/)).not.toBeChecked();
	const search = page.getByRole("searchbox", { name: "搜尋儲存庫" });
	await search.fill("observability");
	await expect.element(check(/metrics/)).toBeVisible();
	await expect.element(check(/api/)).not.toBeInTheDocument();
	await search.fill("");
	await button(/^GitHub/).click();
	await expect.element(check(/shop/)).not.toBeChecked();
	await expect.element(check(/metrics/)).not.toBeInTheDocument();
	await button("加入儲存庫").click();
	expect(onprojects).toHaveBeenCalledWith("github");
	projects.push(
		repo("wallet", "github", "store/wallet"),
		repo("unrelated", "github", "store/unrelated"),
	);
	await host.rerender({ ...props, catalogRevision: 1, addedRepo: "wallet" });
	await expect.element(check(/wallet/)).toBeChecked();
	await expect.element(check(/unrelated/)).not.toBeChecked();
	await expect.element(name).toHaveValue("結帳平台");
	await check(/wallet/).click();
	const before = reads;
	await button("重新讀取專案工作").click();
	await vi.waitFor(() => expect(reads).toBeGreaterThan(before));
	await expect.element(check(/wallet/)).not.toBeChecked();
	await expect.element(name).toHaveValue("結帳平台");
	await check(/wallet/).click();
	expect(writes).toEqual([]);
	await button("儲存變更").click();
	await expect.element(button("編輯專案")).toBeVisible();
	expect(writes).toEqual([
		{
			action: "updateProject",
			id,
			name: "結帳平台",
			repoIds: ["api", "wallet"],
			expected: { name: "商店", repoIds: ["api", "shop"] },
		},
	]);
	await page.viewport(390, 844);
	await page.getByRole("combobox", { name: "目前專案" }).selectOptions(fullId);
	await button("編輯專案").click();
	projects.push(repo("extra"));
	await host.rerender({ ...props, catalogRevision: 2, addedRepo: "extra" });
	await expect.element(check(/extra/)).toBeDisabled();
	await expect.element(check(/extra/)).not.toBeChecked();
	await expect.element(page.getByRole("status")).toHaveTextContent(/20/);
	await expect.element(name).toHaveValue("共用程式庫");
	const dialog = page.getByRole("dialog").element();
	expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth + 1);
	await name.fill("未送出的修改");
	board.projects[0].name = "其他裝置已變更";
	await button("重新讀取專案工作").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent(/已更新專案/);
	await expect.element(button("儲存變更")).toBeDisabled();
	await expect.element(name).toHaveValue("未送出的修改");
	await button("取消").click();
	await expect.element(page.getByRole("heading", { name: "其他裝置已變更" })).toBeVisible();
	expect(writes).toHaveLength(1);
});

it("[work.ui] saves a multi-repository work item without submitting a plan", async () => {
	await page.viewport(375, 812);
	const { submissions } = setup();
	await button("收件匣").click();
	await button("專案工作").click();
	await button("新增專案").click();
	await page.getByLabelText("專案名稱").fill("測試商店");
	await expect.element(page.getByRole("combobox", { name: "目前專案" })).not.toBeInTheDocument();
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
		.getByRole("dialog", { name: "專案管理" })
		.getByRole("button", { name: "儲存庫管理" })
		.click();
	const closeManager = button("關閉儲存庫管理").element();
	await button("關閉儲存庫管理").click();
	// The native dialog fires close asynchronously. Let the resulting board
	// refresh finish before the test restores the browser's real fetch.
	await vi.waitFor(() => expect(closeManager.isConnected).toBe(false));
	await expect.element(button("關閉專案工作")).toBeEnabled();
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
	await page.getByLabelText("Glimmer 自主改進進度").click();
	await expect.element(page.getByText("程式編輯 · 候選修改")).toBeVisible();
	await expect.element(page.getByText(/行為測試未執行/)).toBeVisible();
	await page.viewport(390, 844);
	status.state = "paused";
	status.runs[0]!.tokens = 2345;
	update();
	await expect.element(page.getByText("2,345 tokens", { exact: true })).toBeVisible();
	await expect.element(page.getByText(/coder\.apply_patch/)).toBeVisible();
	await expect.element(page.getByText(/#2 verifier · 等待模型/)).toBeVisible();
	const panel = document.querySelector("details.improvement");
	expect(panel?.hasAttribute("open")).toBe(true);
	expect(panel!.scrollWidth).toBeLessThanOrEqual(panel!.clientWidth + 1);
	status.runs.length = 0;
	status.state = "unavailable";
	status.checked = 0;
	update();
	await expect.element(page.getByText("進度暫時無法讀取")).toBeVisible();
	await expect.element(page.getByText("尚無可顯示的執行紀錄。")).toBeVisible();
	await expect.element(page.getByText(/coder\.apply_patch/)).not.toBeInTheDocument();
	await button("關閉收件匣").click();
	await expect.element(draft).toHaveValue("keep my draft");
});

it("[improvement.timeline] shows the latest tools above the fold and preserves manual choices as new runs arrive", async () => {
	await page.viewport(390, 844);
	const now = Date.now();
	const latest: ImprovementRun = {
		started: now,
		ended: null,
		area: "editing",
		kind: "draft",
		stage: "verifier",
		status: "running",
		task: "IN_PROGRESS",
		roles: ["coder", "verifier"],
		turns: [
			{
				role: "coder",
				phase: "tool",
				tokens: 950,
				ms: 1250,
				tools: ["coder.filesystem.read_file"],
			},
			{ role: "coder", phase: "tool", tokens: 982, ms: 1900, tools: ["coder.apply_patch"] },
			{ role: "verifier", phase: "request", tokens: 0, ms: 0, tools: [] },
		],
		tools: [],
		requests: 3,
		tokens: 1932,
		cache: 80,
		truncated: 0,
		ms: 3150,
		toolErrors: 0,
		syntax: true,
		boundary: null,
		behavior: false,
	};
	const prior: ImprovementRun = {
		...latest,
		area: "memory",
		kind: "candidate",
		started: now - 2500,
		ended: now - 100,
		status: "mismatch",
		task: "DONE",
		stage: "grade",
		tokens: 966,
		turns: [],
		roles: ["verifier"],
		tools: ["verifier.git.diff"],
		boundary: false,
		behavior: true,
	};
	const status: ImprovementProgress = {
		checked: now,
		state: "running",
		total: 2,
		proposals: 1,
		controls: 0,
		next: "discovery",
		directions: [{ area: "editing", proposals: 1, readyForTests: 1, verified: 0 }],
		runs: [latest, prior],
	};
	const view = presentImprovement(status);
	expect(view.details[0]!.lines).toEqual([
		"驗證中 · 進行中 · 尚無結束紀錄",
		"3 次請求 · 1,932 tokens · 快取 80 · 模型 3.1 秒",
		"#1 coder · 呼叫工具 · 950 tokens · 1.3 秒　coder.filesystem.read_file",
		"#2 coder · 呼叫工具 · 982 tokens · 1.9 秒　coder.apply_patch",
		"#3 verifier · 等待模型",
		"工具錯誤 0 · 截斷 0",
		"語法通過 · 範圍待確認 · 行為測試未執行",
	]);
	expect(view.details[1]!.lines.slice(-4)).toEqual([
		"角色　verifier",
		"工具　verifier.git.diff",
		"工具錯誤 0 · 截斷 0",
		"語法通過 · 範圍未通過 · 行為測試已執行",
	]);
	const { update } = setup(false, false, status);
	await button("收件匣").click();
	const search = page.getByRole("searchbox", { name: "搜尋任務" });
	await search.fill("訂單");
	await page.getByLabelText("Glimmer 自主改進進度").click();
	await button("逐輪紀錄").click();
	await expect.element(page.getByText("#3 verifier · 等待模型")).toBeVisible();
	const panel = document.querySelector<HTMLElement>("details.improvement[open]")!;
	const viewport = panel.parentElement!;
	expect(viewport.scrollTop).toBe(0);
	const [current, history] = panel.querySelectorAll<HTMLDetailsElement>(".trial");
	expect(current!.open).toBe(true);
	expect(history!.open).toBe(false);
	for (const [width, height] of [
		[1152, 820],
		[320, 568],
		[390, 844],
	] as const) {
		await page.viewport(width, height);
		const verifier = page.getByText("#3 verifier · 等待模型").element().getBoundingClientRect();
		const patch = page.getByText("coder.apply_patch").element().getBoundingClientRect();
		expect(verifier.top).toBeGreaterThanOrEqual(viewport.getBoundingClientRect().top);
		expect(verifier.bottom).toBeLessThanOrEqual(patch.top);
		expect(patch.bottom).toBeLessThanOrEqual(viewport.getBoundingClientRect().bottom);
	}
	expect(history!.querySelector<HTMLElement>(".scale span")!.style.width).toBe("50%");
	await page.getByText("程式編輯 · 候選修改").click();
	await page.getByText("記憶與上下文 · 候選驗證").click();
	await expect.element(page.getByText("行為測試已執行")).toBeVisible();
	expect(history!.innerText).toContain("範圍未通過");
	expect(history!.innerText).not.toContain("行為測試通過");
	expect(history!.innerText).toContain("verifier.git.diff");
	const focused = history!.querySelector("summary")!;
	focused.focus();
	status.runs.unshift({
		...latest,
		started: now + 10,
		kind: "discovery",
		area: "planning",
		turns: [],
	});
	status.total++;
	update();
	await expect.element(page.getByText("探索階段尚未驗證功能")).toBeVisible();
	expect(current!.open).toBe(false);
	expect(history!.open).toBe(true);
	expect(document.activeElement).toBe(focused);
	await page.getByText("各方向的提案與審查").click();
	const directions = panel.querySelector<HTMLDetailsElement>("details.areas")!;
	const heading = directions.querySelector("summary")!;
	heading.focus();
	status.runs.unshift({ ...latest, started: now + 20, area: "search", kind: "control" });
	status.total++;
	update();
	await expect.element(page.getByText("程式搜尋 · 控制題")).toBeVisible();
	expect(directions.open).toBe(true);
	expect(document.activeElement).toBe(heading);
	await page.viewport(320, 700);
	expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth + 1);
	await button("回到任務").click();
	await expect.element(search).toHaveValue("訂單");
});

it("[improvement.lanes] explains all three workers, opens the selected review and keeps typed evidence separate on phone and desktop", async () => {
	await page.viewport(320, 568);
	const { progress } = improvementFixture(Date.now());
	progress.missing = 1;
	const { update } = setup(false, false, progress);
	const draft = page.getByPlaceholder("輸入訊息…");
	await draft.fill("等一下繼續");
	await button("收件匣").click();
	await page.getByLabelText("Glimmer 自主改進進度").click();
	await button("逐輪紀錄").click();
	const workers = page.getByRole("group", { name: "模型派工狀態" });
	await expect.element(workers).toBeVisible();
	const summaries = [...workers.element().querySelectorAll("summary")];
	expect(summaries).toHaveLength(3);
	expect(new Set(summaries.map((s) => s.getBoundingClientRect().top)).size).toBe(1);
	await expect.element(page.getByText(/7 筆中有 1 筆損壞/)).toBeVisible();
	const panel = document.querySelector<HTMLDetailsElement>("details.improvement[open]")!;
	const trials = panel.querySelectorAll<HTMLDetailsElement>(".trial");
	expect(trials[0]!.innerText).toContain("Glimmer");
	expect(trials[0]!.innerText).toContain("行為測試未執行");
	expect(trials[0]!.innerText).not.toContain("行為測試通過");
	await workers.getByText("Glimmer", { exact: true }).click();
	expect(summaries[0]!.clientWidth).toBeGreaterThan(workers.element().clientWidth * 0.9);
	await expect.element(workers.getByText(/等待單日名額釋出。最早再評估/)).toBeVisible();
	expect(workers.element().textContent).toMatch(/模型目錄可用.*推論狀態未確認/);
	expect(workers.element().textContent).toContain("剩餘 0 次");
	await workers.getByText("Inkling", { exact: true }).click();
	await expect.element(workers.getByText(/需人工恢復派工。再評估時間未定/)).toBeVisible();
	await workers.getByText("DS1214", { exact: true }).click();
	await expect.element(workers.getByText("剩餘 35 次")).toBeVisible();
	expect(trials[1]!.innerText).toContain("DS1214");
	expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth + 1);
	await page.getByText("查看待審紀錄 · 1 輪").click();
	await button(/^Inkling · 程式編輯/).click();
	expect(trials[2]!.open).toBe(true);
	expect(trials[2]!.innerText).toMatch(/行為測試通過[\s\S]*待人工審查[\s\S]*未整合/);
	expect(document.activeElement).toBe(trials[2]!.querySelector("summary"));
	progress.lanes![0]!.state = "production-busy";
	progress.lanes![1]!.state = "discovery-backoff";
	delete progress.missing;
	update();
	await expect.element(workers.getByText(/先處理使用者工作/)).toBeVisible();
	await expect.element(workers.getByText(/暫緩探索/)).toBeVisible();
	expect(document.activeElement).toBe(trials[2]!.querySelector("summary"));
	expect(panel.innerText).not.toContain("筆損壞");
	await page.viewport(1280, 820);
	progress.lanes![0]!.state = "service-or-version-unavailable";
	progress.lanes![0]!.health = "unavailable";
	progress.lanes![1]!.state = "running";
	update();
	await expect.element(workers.getByText(/模型目錄無法驗證/)).toBeVisible();
	expect(workers.element().textContent).not.toContain("推論中");
	for (const row of trials) row.open = true;
	expect(trials[1]!.innerText).toContain("行為測試失敗");
	expect(trials[3]!.innerText).toContain("審查拒絕");
	expect(trials[3]!.innerText).toContain("原因 · 修改範圍");
	expect(trials[4]!.innerText).toContain("已整合");
	expect(trials[5]!.innerText).toContain("模型未標示");
	expect(trials[5]!.innerText).not.toContain("行為測試通過");
	expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth + 1);
	await button("關閉收件匣").click();
	await expect.element(draft).toHaveValue("等一下繼續");
});

it("[improvement.topics] follows one proposal across models without equating inspection and acceptance", async () => {
	await page.viewport(1220, 850);
	const { progress } = improvementFixture(Date.now());
	const id = "71".repeat(10);
	const [current, prior, parent, issue] = progress.runs;
	for (const run of [current!, prior!, parent!]) run.area = "client";
	const work = { thread: id, target: "codeCaption", topic: "caption-crlf", mode: "fix" } as const;
	Object.assign(current!, {
		work: { ...work, checked: true, changed: true, added: 3, removed: 1, variant: 2 },
		review: "pending",
	});
	Object.assign(prior!, {
		work: { ...work, checked: true, changed: true, variant: 1 },
		behaviorResult: "not-run",
		reason: undefined,
	});
	delete prior!.reason;
	Object.assign(parent!, {
		work,
		kind: "discovery",
		status: "proposed",
		stage: "store-idea",
		behavior: null,
		roles: ["explorer"],
		tools: [],
	});
	delete parent!.behaviorResult;
	delete parent!.review;
	delete parent!.integration;
	Object.assign(issue!, {
		status: "invalid",
		kind: "discovery",
		area: "planning",
		work: { target: "planInputWindow", rejection: "length" },
		behavior: null,
	});
	delete issue!.review;
	delete issue!.behaviorResult;
	delete issue!.integration;
	progress.runs = [current!, prior!, parent!, issue!];
	const { update } = setup(false, false, progress);
	const draft = page.getByPlaceholder("輸入訊息…");
	await draft.fill("待續");
	await button("收件匣").click();
	await page.getByLabelText("Glimmer 自主改進進度").click();
	const panel = document.querySelector<HTMLDetailsElement>("details.improvement[open]")!;
	const groups = () => panel.querySelectorAll("button[data-thread]");
	expect(groups()).toHaveLength(2);
	const title = page.getByRole("heading", { name: "修正換行符號造成的程式碼行數誤差" });
	await expect.element(title).toBeVisible();
	expect(panel.querySelector(".story")!.textContent).toContain("比對不同版本");
	expect(panel.querySelector(".story")!.textContent).toContain("+3 −1 行");
	expect(panel.querySelector(".story")!.textContent).toContain("檢視版本與交付內容一致");
	expect(panel.querySelector(".story")!.textContent).not.toContain("行為測試通過");
	const trials = panel.querySelectorAll<HTMLDetailsElement>("details.trial");
	expect(trials).toHaveLength(3);
	const replay = {
		total: 38,
		baseline: 38,
		passed: 38,
		regressions: 0,
		decision: "unchanged",
	} as const;
	current!.work!.replay = replay;
	prior!.work!.replay = replay;
	update();
	await expect.poll(() => trials[0]!.innerText).toContain("原版 38/38 → 本稿 38/38");
	expect(trials[0]!.innerText).not.toContain("行為測試未執行");
	expect(panel.querySelector(".story")!.textContent).toContain("保留原版");
	expect(panel.querySelectorAll(".steps li")).toHaveLength(3);
	delete current!.work!.replay;
	delete prior!.work!.replay;
	update();
	await expect.poll(() => panel.querySelectorAll(".steps li").length).toBe(4);
	expect(trials[0]!.open).toBe(true);
	expect(trials[1]!.open).toBe(false);
	await button("展開全部").click();
	expect([...trials].every((t) => t.open)).toBe(true);
	expect(trials[1]!.innerText).toContain("DS1214");
	expect(trials[1]!.innerText).toContain("判定依據與用量");
	const focused = trials[1]!.querySelector("summary")!;
	focused.focus();
	const story = panel.querySelector<HTMLElement>(".story")!;
	story.scrollTop = 80;
	const position = story.scrollTop;
	progress.runs.unshift({
		...issue!,
		started: Date.now() + 100,
		area: "search",
		work: { target: "contextLines" },
	});
	update();
	await expect.poll(() => groups().length).toBe(3);
	expect(document.activeElement).toBe(focused);
	expect(story.scrollTop).toBe(position);
	expect(trials[1]!.open).toBe(true);
	await button(/^需處理/).click();
	expect(groups()).toHaveLength(2);
	await button(/^待審/).click();
	expect(groups()).toHaveLength(1);
	Object.assign(current!, { behavior: true, behaviorResult: "failed" });
	Object.assign(prior!, { review: "rejected" });
	update();
	await expect.poll(() => groups().length).toBe(0);
	await button(/^需處理/).click();
	await button(/用戶端.*修正換行符號/).click();
	expect(panel.querySelector(".story")!.textContent).toContain("檢查未通過的步驟");
	expect(panel.querySelector(".story")!.textContent).not.toContain("待驗證");
	await page.viewport(320, 568);
	await button(/^選擇主題/).click();
	await button(/^全部/).click();
	await button(/任務規劃.*規劃輸入與摘要預算/).click();
	await expect.element(page.getByText("輸出到達上限，未採用不完整的提案。")).toBeVisible();
	expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth + 1);
	await button("關閉收件匣").click();
	await expect.element(draft).toHaveValue("待續");
});

it("[improvement.quality] separates recent outcomes and blocked reads from cumulative progress", async () => {
	await page.viewport(320, 650);
	const { progress } = improvementFixture(Date.now());
	progress.total = 390;
	progress.state = "safety-stop";
	Object.assign(progress.runs[0]!, {
		status: "scope",
		scopeCategory: "read-target",
		task: "other",
		stage: "inspect",
		syntax: null,
		boundary: null,
	});
	Object.assign(progress.runs[1]!, {
		status: "invalid",
		kind: "discovery",
		work: { rejection: "length" },
		truncated: 2,
		behaviorResult: undefined,
	});
	setup(false, false, progress);
	await button("收件匣").click();
	await page.getByLabelText("Glimmer 自主改進進度").click();
	await button("模型狀態").click();
	const panel = page.getByRole("region", { name: "近期產出" });
	await expect.element(panel).toBeVisible();
	expect(panel.element().textContent).toContain("最近 6 輪已結束的工作");
	const metrics = Array.from(panel.element().querySelectorAll("dl > div"), (row) => [
		row.querySelector("dt")?.textContent,
		row.querySelector("dd")?.textContent,
	]);
	expect(metrics).toEqual([
		["登記提案", "0/1"],
		["產出草稿", "4/5"],
		["行為測試通過", "3/3"],
	]);
	expect(panel.element().textContent).toContain("拒收 1 · 截斷 2 次 · 逾時 0 · 越界 1");
	for (const width of [320, 390, 1280]) {
		await page.viewport(width, 820);
		expect(panel.element().scrollWidth).toBeLessThanOrEqual(panel.element().clientWidth + 1);
	}
	await button("← 返回主題").click();
	await button("逐輪紀錄").click();
	await expect.element(page.getByText("讀檔目標與核准檔案不符，已攔下讀取。")).toBeVisible();
});
