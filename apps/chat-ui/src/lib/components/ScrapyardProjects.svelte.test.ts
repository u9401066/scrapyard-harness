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
		if (path === "workspace/projects/source") {
			if (body.action === "connect")
				return Response.json({ code: "ABCD1234ABCD", proof: "connect" });
			if (body.action === "repos")
				return Response.json({
					owner: "coder",
					repos: [{ source: "coder/library", private: true }],
					more: false,
				});
			if (body.action === "preview")
				return Response.json({
					code: "1234567890AB",
					proof: "publish",
					paths: ["README.md"],
					bytes: 25,
					excluded: 1,
					sha: body.sha,
					visibility: body.visibility,
					destination: "coder/" + body.name,
				});
			if (body.action === "publish")
				return Response.json({
					url: "https://github.com/coder/api",
					sha: "c".repeat(40),
					visibility: body.visibility,
				});
			if (body.action === "begin") return Response.json({ proof: "test" });
			if (body.action === "batch") return Response.json({ received: 1 });
			const repoId = body.name ?? "sample";
			projects.push({ ...projects[0]!, repoId });
			return Response.json({ repoId });
		}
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
	await button("更多對話工具").click();
	await button("儲存庫管理").click();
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
	await expect.element(button("開啟 2 個儲存庫")).toBeDisabled();
	await page.viewport(360, 710);
	const retry = button("重試失敗項目");
	await expect.element(retry).toBeVisible();
	const bounds = retry.element().getBoundingClientRect();
	expect(
		document.elementFromPoint(bounds.x + bounds.width / 2, bounds.bottom - 3)?.closest("button"),
	).toBe(retry.element());
	await retry.click();
	await button("確認抓取").click();
	await expect.element(button("開啟 2 個儲存庫")).toBeEnabled();
	expect(requests[2]?.body).toEqual({
		approved: true,
		projects: [{ repoId: "web", branch: "main", upstream: "origin/main" }],
	});
	await button("開啟 2 個儲存庫").click();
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
	await button("更多對話工具").click();
	await button("儲存庫管理").click();
	await button("GitHub").click();
	const name = page.getByPlaceholder("owner/repository");
	await name.fill("test/../bad");
	await expect.element(page.getByText(/勿輸入網址/)).toBeVisible();
	await name.fill("team/demo");
	await page.getByText("連結伺服器上的資料夾與手動操作").click();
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
	await button("更多對話工具").click();
	await button("儲存庫管理").click();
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
	await button("更多對話工具").click();
	await button("儲存庫管理").click();
	await page.getByLabelText("選取 web").click();
	await button("儲存群組").click();
	await page.getByLabelText("固定版本組合").click();
	await page.getByLabelText("群組名稱").fill("版本驗證");
	await button("確認儲存").click();
	await expect.element(page.getByText(/已固定版本組合/)).toBeVisible();
	expect(requests[0]?.body).toMatchObject({
		pins: ["api", "web"].map((repoId) => ({ repoId, sha: "a".repeat(40) })),
	});
	await page.getByLabelText("開工版本").selectOptions("upstream");
	await expect.element(button("開啟 2 個儲存庫")).toBeDisabled();
	await expect.element(page.getByText(/版本組合與目前版本不同/)).toBeVisible();
	await page.getByLabelText("開工版本").selectOptions("head");
	await button("開啟 2 個儲存庫").click();
	await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
	expect(requests.slice(1).map((r) => r.body.template)).toEqual(
		Array(2).fill({ id: "group1", version: 1 }),
	);
});

it("[environment.verify] confirms the exact version and requires separate consent for missing packages", async () => {
	await page.viewport(360, 710);
	const requests = workspace();
	await button("更多對話工具").click();
	await button("儲存庫管理").click();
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

it("[sources.add] creates a demo, then filters local files before any upload", async () => {
	await page.viewport(360, 740);
	const requests = workspace();
	await button("更多對話工具").click();
	await button("儲存庫管理").click();
	await button("新增儲存庫").click();
	await button("建立測試專案").click();
	await expect.element(page.getByRole("checkbox", { name: "選取 temperature-lab" })).toBeChecked();
	expect(requests[0]?.body).toEqual({ action: "demo", name: "temperature-lab", approved: true });
	await button("新增儲存庫").click();
	await button("本機資料夾").click();
	const picker = page.getByLabelText("選擇本機資料夾").element() as HTMLInputElement;
	const transfer = new DataTransfer();
	for (const path of [
		"sample/src/main.ts",
		"sample/local.txt",
		"sample/.env.local",
		"sample/.git/config",
		"sample/node_modules/lib.js",
	]) {
		const file = new File(["test"], path.split("/").at(-1)!);
		Object.defineProperty(file, "webkitRelativePath", { value: path });
		transfer.items.add(file);
	}
	picker.files = transfer.files;
	picker.dispatchEvent(new Event("change", { bubbles: true }));
	await page.getByText(/略過 3 項/).click();
	await page.getByRole("checkbox", { name: "local.txt" }).click();
	await expect.element(page.getByText(/略過 4 項/)).toBeVisible();
	expect(requests).toHaveLength(1);
	await button("確認匯入副本").click();
	await expect.element(page.getByRole("checkbox", { name: "選取 sample" })).toBeChecked();
	expect(requests[2]?.body).toMatchObject({
		action: "batch",
		files: [{ path: "src/main.ts", data: "dGVzdA==" }],
	});
	expect(requests.map((r) => r.body.action)).toEqual(["demo", "begin", "batch", "finish"]);
});
it("[sources.github] imports a selected private repository and reviews a public snapshot separately", async () => {
	const requests = workspace();
	await button("更多對話工具").click();
	await button("儲存庫管理").click();
	await button("新增儲存庫").click();
	await button("GitHub").click();
	await button("連線 GitHub").click();
	await expect
		.element(page.getByRole("link", { name: "在 VS Code 核對" }))
		.toHaveAttribute(
			"href",
			"vscode://scrapyard.scrapyard-vscode-client/review-github?code=ABCD1234ABCD",
		);
	await button("已核准，載入儲存庫").click();
	await button(/coder\/library/).click();
	await button("確認複製專案").click();
	await expect.element(page.getByRole("checkbox", { name: "選取 library" })).toBeChecked();
	expect(requests[2]?.body).toMatchObject({
		source: "coder/library",
		name: "library",
		action: "clone",
		proof: "connect",
	});
	await button("api 匯出至 GitHub").click();
	await expect.element(button("私人")).toHaveAttribute("aria-pressed", "true");
	await button("公開").click();
	await button("預覽匯出").click();
	await expect.element(page.getByText(/任何人都能讀取/)).toBeVisible();
	await expect.element(button("確認公開發布")).toBeDisabled();
	await page.getByPlaceholder("coder/api").fill("coder/wrong");
	await expect.element(button("確認公開發布")).toBeDisabled();
	expect(requests).toHaveLength(4);
	await page.getByPlaceholder("coder/api").fill("coder/api");
	await button("確認公開發布").click();
	await expect.element(page.getByText("已發布 · 公開")).toBeVisible();
	expect(requests.at(-1)?.body).toEqual({
		action: "publish",
		proof: "publish",
		confirm: "coder/api",
		visibility: "public",
		approved: true,
	});
});
