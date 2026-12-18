// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import WorkspaceHost from "./__tests__/WorkspaceHost.svelte";

const button = (name: string | RegExp) =>
	page.getByRole("button", { name, exact: typeof name === "string" });
const desktop = { width: innerWidth, height: innerHeight };
afterEach(async () => {
	vi.unstubAllGlobals();
	await page.viewport(desktop.width, desktop.height);
});

function workspace(empty = false) {
	const session = { id: "first", repoId: "", updatedAt: Date.now() };
	const projects = ["api", "web"].map((repoId) => ({
		repoId,
		branch: "main",
		upstream: "origin/main",
		head: "a".repeat(40),
		remoteHead: "b".repeat(40),
		ahead: 0,
		behind: 1,
		dirty: repoId === "web",
		setup: ["npm ci", "npm run build", "npm run test"],
		remoteSetup: ["pnpm install --frozen-lockfile"],
		error: null,
	}));
	const groups: object[] = [];
	const requests: { path: string; body: Record<string, unknown> }[] = [];
	let failed = true;
	vi.stubGlobal(
		"EventSource",
		class {
			close() {}
		},
	);
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, options?: RequestInit) => {
		const path = String(input).replace("/workspaces/api/", "");
		const body = JSON.parse(String(options?.body ?? "{}"));
		if (options?.method === "POST") requests.push({ path, body });
		if (path === "models")
			return Response.json({ data: empty ? [] : [{ id: "scrapyard/api (remote)" }] });
		if (path === "sessions?approvals=counts") return Response.json([session]);
		if (path === "sessions/first/messages") return Response.json({ messages: [], more: false });
		if (path === "sessions/first/task-route")
			return Response.json({ workflowMode: "PLAN", status: "RUNNING", steps: [], agentRuns: [] });
		if (path === "sessions/first/workbench")
			return Response.json({ controls: { paused: false }, approvals: [] });
		if (path === "sessions/first/checkpoints") return Response.json([]);
		if (path === "workspace/projects")
			return Response.json({
				groups,
				projects: empty ? [] : projects,
				environment: {
					node: "24.0.0",
					runtime: { image: "node@sha256:" + "b".repeat(64), available: !empty },
					npm: "11.0.0",
					git: "2.34.0",
					provider: "auto",
					root: true,
					data: true,
					profile: "adaptive",
					workers: 2,
				},
			});
		if (path === "workspace/projects/verify") {
			return Response.json({
				sha: body.sha,
				stage: body.downloads ? "passed" : "cache",
				lockHash: "a".repeat(64),
				image: "node@sha256:" + "b".repeat(64),
				ms: 900,
				at: Date.now(),
				dependencies: 1,
				downloads: body.downloads,
			});
		}
		if (path === "workspace/projects/groups") {
			const g = { id: "group1", version: 1, ...body };
			groups.push(g);
			return Response.json(g);
		}
		if (path === "workspace/projects/sync") {
			const results = body.projects.map(({ repoId }: { repoId: string }) => ({
				repoId,
				ok: repoId !== "web" || !failed,
				message: "抓取失敗",
			}));
			failed = false;
			return Response.json(results);
		}
		if (path === "workspace/projects/open") {
			if (body.sessionId) session.repoId = body.repoId;
			return Response.json({
				id: body.sessionId ?? "other",
				repoId: body.repoId,
				workflowMode: "PLAN",
			});
		}
		throw new Error(path);
	});
	render(WorkspaceHost);
	return requests;
}
it("[projects.manage] confirms a group fetch, retries only failed repos and opens pinned worktrees without losing the draft", async () => {
	const requests = workspace();
	const draft = page.getByPlaceholder("輸入訊息…");
	await draft.fill("保留工作");
	await button("專案管理").click();
	await page.getByLabelText("選取 web").click();
	await page.getByLabelText("開工版本").selectOptions("upstream");
	await button("儲存群組").click();
	await page.getByLabelText("群組名稱").fill("前後端");
	await button("確認儲存").click();
	await expect.element(button("編輯群組")).toBeVisible();
	expect(requests[0]?.body).toEqual({ name: "前後端", repoIds: ["api", "web"], base: "upstream" });
	await button(/同步上游/).click();
	await button("取消").click();
	expect(requests).toHaveLength(1);
	await button(/同步上游/).click();
	await button("確認抓取").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("抓取失敗");
	await expect.element(button("開啟 2 個專案")).toBeDisabled();
	await page.viewport(360, 710);
	const retry = button("重試失敗項目");
	await expect.element(retry).toBeVisible();
	const bounds = retry.element().getBoundingClientRect();
	expect(
		document.elementFromPoint(bounds.x + bounds.width / 2, bounds.bottom - 3)?.closest("button"),
	).toBe(retry.element());
	await retry.click();
	await button("確認抓取").click();
	await expect.element(button("開啟 2 個專案")).toBeEnabled();
	expect(requests[2]?.body).toEqual({
		approved: true,
		projects: [{ repoId: "web", branch: "main", upstream: "origin/main" }],
	});
	await button("開啟 2 個專案").click();
	await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
	await expect.element(page.getByPlaceholder("輸入開發需求或接續指令…")).toHaveValue("保留工作");
	expect(requests.slice(-2).map((r) => r.body)).toEqual([
		{ repoId: "api", base: "upstream", sha: "b".repeat(40), sessionId: "first" },
		{ repoId: "web", base: "upstream", sha: "b".repeat(40) },
	]);
});
it("[projects.setup] shows safe bootstrap instructions even before the first repository exists", async () => {
	await page.viewport(360, 740);
	const requests = workspace(true);
	await button("專案管理").click();
	const name = page.getByPlaceholder("owner/repository");
	await name.fill("test/../bad");
	await expect.element(page.getByText(/勿輸入網址/)).toBeVisible();
	await name.fill("team/demo");
	await expect
		.element(page.getByText(/git clone -- https/))
		.toHaveTextContent("github.com/team/demo.git");
	await button("環境建置").click();
	await expect.element(page.getByText(/docker pull node@sha256/)).toBeVisible();
	await page.getByText("從零建置 Harness").click();
	await expect.element(page.getByText(/export SCRAPYARD_REPOSITORY_ROOT/)).toBeVisible();
	const panel = page.getByRole("dialog").element();
	expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
	expect(requests).toEqual([]);
});
it("[projects.plan] appends detected setup to an editable draft without executing code", async () => {
	const requests = workspace();
	await page.getByPlaceholder("輸入訊息…").fill("先讀 README");
	await button("專案管理").click();
	await button("api 建置設定").click();
	await page.getByText("專案設定 · scrapyard.manifest.yaml").click();
	await page.getByLabelText("一般執行模式").selectOptions("fast");
	await page.getByLabelText("Harness² 比較模式").selectOptions("parallel");
	await page.getByLabelText("每個任務的執行次數").selectOptions("2");
	await button("帶入建置計畫").click();
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
	await expect
		.poll(() => (draft.element() as HTMLTextAreaElement).value)
		.toMatch(/^先讀 README\n\n[\s\S]+npm ci/);
	const text = (draft.element() as HTMLTextAreaElement).value;
	expect(text).toContain("execution_profile: fast");
	expect(text).toContain("    mode: parallel\n    k: 2");
	expect(requests.map((r) => r.path)).toEqual(["workspace/projects/open"]);
});

it("[environment.save] freezes a group and blocks opening a changed base until the user reviews it", async () => {
	const requests = workspace();
	await button("專案管理").click();
	await page.getByLabelText("選取 web").click();
	await button("儲存群組").click();
	await page.getByLabelText("固定環境範本").click();
	await page.getByLabelText("群組名稱").fill("版本驗證");
	await button("確認儲存").click();
	await expect.element(page.getByText(/已固定環境範本/)).toBeVisible();
	expect(requests[0]?.body).toMatchObject({
		pins: ["api", "web"].map((repoId) => ({ repoId, sha: "a".repeat(40) })),
	});
	await page.getByLabelText("開工版本").selectOptions("upstream");
	await expect.element(button("開啟 2 個專案")).toBeDisabled();
	await expect.element(page.getByText(/環境範本與目前版本不同/)).toBeVisible();
	await page.getByLabelText("開工版本").selectOptions("head");
	await button("開啟 2 個專案").click();
	await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
	expect(requests.slice(1).map((r) => r.body.template)).toEqual(
		Array(2).fill({ id: "group1", version: 1 }),
	);
});

it("[environment.verify] confirms the exact version and requires separate consent for missing packages", async () => {
	await page.viewport(360, 710);
	const requests = workspace();
	await button("專案管理").click();
	await button("api 建置設定").click();
	await button("驗證此版本").click();
	await button("取消").click();
	expect(requests).toEqual([]);
	await button("驗證此版本").click();
	const consent = page.getByLabelText(/允許伺服器從 npm/);
	await expect.element(consent).not.toBeChecked();
	await button("確認驗證").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("缺少套件");
	const body = {
		repoId: "api",
		base: "head",
		sha: "a".repeat(40),
		approved: true,
		downloads: false,
	};
	expect(requests).toEqual([{ path: "workspace/projects/verify", body }]);
	await button("驗證此版本").click();
	await consent.click();
	await button("確認驗證").click();
	await expect.element(page.getByText(/安裝、建置與測試通過 ·/)).toBeVisible();
	expect(requests[1]?.body).toEqual({ ...body, downloads: true });
	const panel = page.getByRole("dialog").element();
	expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
	await button("驗證此版本").click();
	await expect.element(consent).not.toBeChecked();
});
