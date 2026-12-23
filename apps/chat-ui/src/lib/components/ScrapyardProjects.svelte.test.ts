// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import WorkspaceHost from "./__tests__/WorkspaceHost.svelte";
import ScrapyardProjects from "./ScrapyardProjects.svelte";

const button = (name: string | RegExp) =>
	page.getByRole("button", { name, exact: typeof name === "string" });
const desktop = { width: innerWidth, height: innerHeight };
afterEach(async () => {
	vi.unstubAllGlobals();
	await page.viewport(desktop.width, desktop.height);
});

function workspace(
	empty = false,
	intercept?: (body: Record<string, unknown>) => object | undefined,
) {
	const session = { id: "first", repoId: "", updatedAt: Date.now() };
	const projects = ["api", "web"].map((repoId) => ({
		repoId,
		provider: repoId === "api" ? "github" : "gitlab",
		source: repoId === "api" ? "coder/api" : "studio/frontend/web",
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
			const override = intercept?.(body);
			if (override) return Response.json(override);
			const lab = body.provider === "gitlab";
			const scope = lab ? { provider: "gitlab" } : {};
			const owner = lab ? "lab-user" : "coder";
			if (body.action === "connect")
				return Response.json({
					...scope,
					code: "ABCD1234ABCD",
					proof: lab ? "lab-access" : "connect",
				});
			if (body.action === "cancel") return Response.json({ ok: true });
			if (body.action === "repos") {
				if (lab)
					return Response.json({
						...scope,
						owner,
						repos:
							body.page === 1
								? [{ source: "studio/examples", private: false }]
								: [{ source: "studio/team/library", private: true }],
						more: body.page === 1,
					});
				return Response.json({
					owner,
					repos: [{ source: "coder/library", private: true }],
					more: false,
				});
			}
			if (body.action === "preview")
				return Response.json({
					...scope,
					code: "1234567890AB",
					proof: lab ? "lab-preview" : "publish",
					paths: ["README.md"],
					bytes: 25,
					excluded: 1,
					sha: body.sha,
					visibility: body.visibility,
					destination: owner + "/" + body.name,
				});
			if (body.action === "publish")
				return Response.json({
					...scope,
					url: (lab ? "https://gitlab.com/" : "https://github.com/") + body.confirm,
					sha: "c".repeat(40),
					visibility: body.visibility,
				});
			if (body.action === "begin") return Response.json({ proof: "test" });
			if (body.action === "batch") return Response.json({ received: 1 });
			const repoId = body.name ?? "sample";
			projects.push({
				...projects[0]!,
				repoId,
				provider: body.action === "clone" ? (body.provider ?? "github") : "local",
				source: body.source ?? "",
			});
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
	await button("本機").click();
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
	await button("api 匯出至 GitHub 或 GitLab").click();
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

it("[sources.gitlab] browses nested projects, cancels a preview and separately confirms private and public snapshots", async () => {
	await page.viewport(360, 740);
	const requests = workspace();
	await button("更多對話工具").click();
	await button("儲存庫管理").click();
	await button("新增儲存庫").click();
	await button("GitLab").click();
	const name = page.getByPlaceholder("group/subgroup/repository");
	for (const invalid of [
		"https://github.com/studio/library",
		"github.com/studio/library",
		"studio/../library",
		"studio/library?ref=main",
		"https://user@gitlab.com/studio/library",
	]) {
		await name.fill(invalid);
		await expect.element(button("確認複製專案")).toBeDisabled();
	}
	expect(requests).toHaveLength(0);
	await button("連線 GitLab").click();
	await expect
		.element(page.getByRole("link", { name: "在 VS Code 核對" }))
		.toHaveAttribute(
			"href",
			"vscode://scrapyard.scrapyard-vscode-client/review-gitlab?code=ABCD1234ABCD",
		);
	await button("已核准，載入儲存庫").click();
	await expect.element(button(/studio\/examples/)).toBeVisible();
	await button("下一頁").click();
	await expect.element(button("下一頁")).toBeDisabled();
	await page.getByPlaceholder("篩選本頁專案").fill("team");
	await button(/studio\/team\/library/).click();
	await expect.element(name).toHaveValue("studio/team/library");
	await button("確認複製專案").click();
	await expect.element(page.getByRole("checkbox", { name: "選取 library" })).toBeChecked();
	expect(requests.map((r) => r.body)).toEqual([
		{ action: "connect", provider: "gitlab", approved: true },
		{ action: "repos", provider: "gitlab", proof: "lab-access", page: 1 },
		{ action: "repos", provider: "gitlab", proof: "lab-access", page: 2 },
		{
			action: "clone",
			provider: "gitlab",
			approved: true,
			name: "library",
			source: "studio/team/library",
			proof: "lab-access",
		},
	]);
	await button("api 匯出至 GitHub 或 GitLab").click();
	await expect.element(button("預覽匯出")).toBeDisabled();
	await button("GitLab").click();
	await expect.element(button("私人")).toHaveAttribute("aria-pressed", "true");
	await button("公開").click();
	await button("預覽匯出").click();
	await expect
		.element(page.getByText(/任何人都能讀取/))
		.toHaveTextContent("gitlab.com/lab-user/api");
	await expect.element(button("確認公開發布")).toBeDisabled();
	await expect.element(button("GitHub")).not.toBeInTheDocument();
	await button("取消預覽").click();
	await button("私人").click();
	await button("預覽匯出").click();
	await page.getByText("核對將發布的檔案").click();
	await expect.element(page.getByText("README.md")).toBeVisible();
	await expect
		.element(page.getByRole("link", { name: "使用 Insiders" }))
		.toHaveAttribute(
			"href",
			"vscode-insiders://scrapyard.scrapyard-vscode-client/review-gitlab?code=1234567890AB",
		);
	await page.getByPlaceholder("lab-user/api").fill("coder/api");
	await expect.element(button("確認私人發布")).toBeDisabled();
	await page.getByPlaceholder("lab-user/api").fill("lab-user/api");
	await button("確認私人發布").click();
	await expect.element(page.getByText("已發布 · 私人")).toBeVisible();
	await expect
		.element(page.getByRole("link", { name: /gitlab.com\/lab-user/ }))
		.toHaveAttribute("href", "https://gitlab.com/lab-user/api");
	const preview = {
		action: "preview",
		provider: "gitlab",
		repoId: "api",
		sha: "a".repeat(40),
		name: "api",
		proof: "lab-access",
	};
	expect(requests.slice(4).map((r) => r.body)).toEqual([
		{ ...preview, visibility: "public" },
		{ action: "cancel", provider: "gitlab", proof: "lab-preview" },
		{ ...preview, visibility: "private" },
		{
			action: "publish",
			provider: "gitlab",
			proof: "lab-preview",
			approved: true,
			visibility: "private",
			confirm: "lab-user/api",
		},
	]);
	await button("返回儲存庫").click();
	await button("web 匯出至 GitHub 或 GitLab").click();
	await expect.element(button("GitLab")).toHaveAttribute("aria-pressed", "true");
	await expect.element(button("私人")).toHaveAttribute("aria-pressed", "true");
	await page.getByLabelText("新儲存庫名稱").fill("web-snapshot");
	await button("公開").click();
	await button("預覽匯出").click();
	await expect.element(button("確認公開發布")).toBeDisabled();
	await page.getByPlaceholder("lab-user/web-snapshot").fill("lab-user/web-snapshot");
	await button("確認公開發布").click();
	await expect.element(page.getByText("已發布 · 公開")).toBeVisible();
	expect(requests.slice(-2).map((r) => r.body)).toEqual([
		{ ...preview, repoId: "web", name: "web-snapshot", visibility: "public" },
		{
			action: "publish",
			provider: "gitlab",
			proof: "lab-preview",
			visibility: "public",
			confirm: "lab-user/web-snapshot",
			approved: true,
		},
	]);
	const dialog = page.getByRole("dialog").element();
	expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
});

it("[sources.boundary] keeps authorizations separate and rejects wrong-platform or altered snapshot replies", async () => {
	let wrongPlatform = true;
	const requests = workspace(false, (body) => {
		if (body.action === "connect" && body.provider === "gitlab" && wrongPlatform) {
			wrongPlatform = false;
			return { code: "1234567890AB", proof: "unexpected" };
		}
		if (body.action === "preview")
			return {
				provider: "gitlab",
				destination: "lab-user/api",
				sha: body.sha,
				visibility: "public",
				proof: "unexpected",
			};
	});
	await button("更多對話工具").click();
	await button("儲存庫管理").click();
	await button("新增儲存庫").click();
	await button("GitHub").click();
	await button("連線 GitHub").click();
	await button("已核准，載入儲存庫").click();
	await button(/coder\/library/).click();
	await button("GitLab").click();
	await expect.element(page.getByPlaceholder("group/subgroup/repository")).toHaveValue("");
	await expect.element(button(/coder\/library/)).not.toBeInTheDocument();
	await button("連線 GitLab").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("平台回覆不符");
	await expect.element(button("已核准，載入儲存庫")).not.toBeInTheDocument();
	await button("連線 GitLab").click();
	await button("已核准，載入儲存庫").click();
	await button(/^儲存庫\s*2$/).click();
	await button("api 匯出至 GitHub 或 GitLab").click();
	await button("公開").click();
	await button("GitLab").click();
	await expect.element(button("私人")).toHaveAttribute("aria-pressed", "true");
	await button("預覽匯出").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("版本不符");
	await expect.element(button("確認公開發布")).not.toBeInTheDocument();
	await button("中斷連線").click();
	expect(requests.at(-1)?.body).toEqual({
		action: "cancel",
		provider: "gitlab",
		proof: "lab-access",
	});
	await button("GitHub").click();
	await expect.element(page.getByText("GitHub · coder")).toBeVisible();
	await button("預覽匯出").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("平台回覆不符");
	expect(requests.at(-1)?.body).toMatchObject({
		action: "preview",
		proof: "connect",
		visibility: "private",
	});
	expect(requests.some((r) => r.body.action === "publish")).toBe(false);
});

it("[projects.providers] filters without losing selection and returns a rescanned public clone to the caller", async () => {
	await page.viewport(360, 740);
	const events: string[] = [];
	let missedRefresh = false;
	const projects = [
		{ repoId: "api", head: "a".repeat(40), provider: "github", source: "dev/api" },
		{ repoId: "web", head: "b".repeat(40), provider: "gitlab", source: "studio/frontend/web" },
	];
	const onclose = vi.fn();
	await render(ScrapyardProjects, {
		props: {
			sid: "",
			sessions: [],
			initial: "api",
			target: "gitlab",
			onscan: (ids) => events.push("scan " + ids.join(",")),
			onadded: (id) => events.push("added " + id),
			onvisit: async () => {
				throw Error("Unrequested navigation");
			},
			onclose,
			api: async <T>(path: string, body?: object) => {
				if (path === "workspace/projects") {
					if (projects.length === 3 && !missedRefresh) {
						missedRefresh = true;
						throw Error("重新掃描時失去連線");
					}
					return {
						projects: [...projects],
						groups: [],
						connectors: { github: true, gitlab: false },
					} as T;
				}
				expect(path).toEqual("workspace/projects/source");
				expect(body).toEqual({
					action: "clone",
					provider: "gitlab",
					source: "studio/ops/checks",
					name: "checks",
					approved: true,
				});
				projects.push({
					repoId: "checks",
					head: "c".repeat(40),
					provider: "gitlab",
					source: "studio/ops/checks",
				});
				return { repoId: "checks" } as T;
			},
		},
	});
	await expect.element(button("GitLab")).toHaveAttribute("aria-pressed", "true");
	await expect.element(button("連線 GitLab")).toBeDisabled();
	await expect.element(button("返回專案編輯")).toBeVisible();
	await button(/^儲存庫\s*2$/).click();
	await page.getByLabelText("儲存庫來源").selectOptions("gitlab");
	await page.getByPlaceholder("搜尋儲存庫").fill("frontend");
	await expect.element(page.getByLabelText("選取 web")).toBeVisible();
	await expect.element(page.getByLabelText("選取 api")).not.toBeInTheDocument();
	await button(/清除篩選/).click();
	await expect.element(page.getByLabelText("選取 api")).toBeChecked();
	await button("web 匯出至 GitHub 或 GitLab").click();
	await expect.element(button("預覽匯出")).toBeDisabled();
	await button("返回儲存庫").click();
	await button("新增儲存庫").click();
	await page
		.getByPlaceholder("group/subgroup/repository")
		.fill("https://gitlab.com/studio/ops/checks.git");
	await button("確認複製專案").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("重新掃描時失去連線");
	await expect.element(button("確認複製專案")).not.toBeInTheDocument();
	expect(events).toEqual(["scan api,web"]);
	await button("重新掃描").click();
	await expect.poll(() => events).toEqual(["scan api,web", "scan api,web,checks", "added checks"]);
	expect(onclose).not.toHaveBeenCalled();
	await button("返回專案編輯").click();
	await expect.poll(() => onclose.mock.calls.length).toBe(1);
});
