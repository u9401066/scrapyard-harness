// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import { navigation } from "./__tests__/appMocks";
import WorkspaceHost from "./__tests__/WorkspaceHost.svelte";
import { closeMobileNav } from "./MobileNav.svelte";

const desktop = [innerWidth, innerHeight] as const;
const button = (name: string) => page.getByRole("button", { name, exact: true });
const region = (name: string) => page.getByRole("region", { name, exact: true });

afterEach(async () => {
	closeMobileNav();
	vi.unstubAllGlobals();
	await page.viewport(...desktop);
});

function openCatalog(failed = false, load?: Promise<void>) {
	const sessions = [
		{ title: "釐清購物車需求" },
		{ title: "驗證結帳流程", repoId: "checkout-api", pendingToolApprovals: 1 },
		{ title: "首頁導覽設計", repoId: "storefront" },
		{ title: "獨立查詢", repoId: "checkout-api" },
		{ title: "舊版畫面", archived: true, repoId: "storefront" },
	].map((entry, i) => ({
		...entry,
		id: crypto.randomUUID(),
		updatedAt: Date.now() - i,
		status: "IDLE",
	}));
	const projects = [
		{
			id: crypto.randomUUID(),
			name: "商店平台",
			repoIds: ["checkout-api", "storefront"],
			sessionIds: [sessions[1].id, sessions[2].id, sessions[4].id],
		},
		{ id: crypto.randomUUID(), name: "資料平台", repoIds: ["events"], sessionIds: [] },
	];
	vi.stubGlobal(
		"EventSource",
		class {
			close() {}
		},
	);
	vi.stubGlobal("fetch", async (url: string) => {
		const path = url.replace("/workspaces/api/", "");
		if (path === "sessions?approvals=counts") return Response.json(sessions);
		if (path === "models") return Response.json({ data: [] });
		if (path.endsWith("/messages")) return Response.json({ messages: [], more: false });
		if (path === "workspace/projects/navigation") {
			await load;
			return failed ? new Response(null, { status: 503 }) : Response.json(projects);
		}
		if (path === "workspace/projects/work") return Response.json({ projects, items: [] });
		if (path === "workspace/projects") return Response.json({ projects: [], groups: [] });
		if (path === "workspace/tasks") return Response.json({ tasks: [], groups: [] });
		throw Error(path);
	});
	render(WorkspaceHost);
	return projects;
}

it("[catalog.projects] keeps standalone chats separate, including a shared repo, and opens an empty project", async () => {
	await page.viewport(1280, 850);
	const projects = openCatalog();
	const linked = region("專案").getByRole("link", { name: /驗證結帳流程/ });
	await expect.element(linked).toBeVisible();
	await expect.element(region("專案").getByRole("link", { name: "首頁導覽設計" })).toBeVisible();
	await expect.element(region("獨立對話").getByRole("link", { name: "獨立查詢" })).toBeVisible();
	await expect
		.element(region("獨立對話").getByRole("link", { name: "釐清購物車需求" }))
		.toHaveAttribute("aria-current", "page");
	await expect.element(button("商店平台")).toHaveTextContent("2 個儲存庫");
	const sidebar = page.getByRole("navigation", { name: "對話清單" }).element();
	expect(sidebar.scrollWidth).toBeLessThanOrEqual(sidebar.clientWidth + 1);
	await button("商店平台").click();
	await expect.element(linked).not.toBeInTheDocument();
	const search = page.getByRole("searchbox", { name: "搜尋對話或專案" });
	await search.fill("商店");
	await expect.element(linked).toBeVisible();
	await expect.element(region("獨立對話")).not.toBeInTheDocument();
	await search.fill("首頁導覽");
	await expect.element(linked).not.toBeInTheDocument();
	await search.fill("STOREfront");
	await expect.element(linked).toBeVisible();
	await expect.element(region("專案").getByRole("link", { name: "首頁導覽設計" })).toBeVisible();
	await search.fill("");
	await expect.element(linked).not.toBeInTheDocument();
	await button("待核准 1 個對話").click();
	await expect.element(linked).toBeVisible();
	await expect.element(button("開啟專案 資料平台")).not.toBeInTheDocument();
	await button("已封存").click();
	await expect.element(region("專案").getByRole("link", { name: "舊版畫面" })).toBeVisible();
	await button("最近").click();
	await button("對話排序 · 依最近更新").click();
	await expect.element(region("專案")).not.toBeInTheDocument();
	await expect.element(page.getByRole("link", { name: /驗證結帳流程/ })).toBeVisible();
	await button("對話排序 · 依專案").click();
	await search.fill("EVENTS");
	await button("開啟專案 資料平台").click();
	await expect.element(page.getByRole("heading", { name: "資料平台" })).toBeVisible();
	expect(navigation.replaceState).toHaveBeenLastCalledWith(
		"/workspaces?view=projects&project=" + projects[1].id,
		expect.anything(),
	);
});

it("shows a phone drawer without horizontal overflow and reports missing membership without guessing", async () => {
	await page.viewport(360, 780);
	openCatalog(true);
	await button("對話清單").click();
	await expect
		.element(page.getByRole("navigation", { name: "對話清單" }).getByRole("status"))
		.toHaveTextContent("暫時無法載入專案");
	await expect.element(region("獨立對話")).not.toBeInTheDocument();
	await expect.element(page.getByRole("link", { name: "獨立查詢" })).toBeVisible();
	const drawer = page.getByRole("navigation", { name: "對話清單" }).element();
	expect(drawer.scrollWidth).toBeLessThanOrEqual(drawer.clientWidth + 1);
});

it("opens the selected project from the phone sidebar", async () => {
	await page.viewport(360, 780);
	openCatalog();
	await button("對話清單").click();
	await expect.element(region("專案").getByRole("link", { name: "首頁導覽設計" })).toBeVisible();
	await button("商店平台").click();
	await expect.element(button("商店平台")).toHaveAttribute("aria-expanded", "false");
	await button("商店平台").click();
	const sidebar = page.getByRole("navigation", { name: "對話清單" }).element();
	expect(sidebar.scrollWidth).toBeLessThanOrEqual(sidebar.clientWidth + 1);
	await button("開啟專案 商店平台").click();
	await expect.element(page.getByRole("heading", { name: "商店平台" })).toBeVisible();
});

it("keeps conversations reachable while membership is still loading", async () => {
	await page.viewport(1280, 850);
	let resolve!: () => void;
	openCatalog(
		false,
		new Promise<void>((done) => {
			resolve = done;
		}),
	);
	await expect.element(page.getByRole("heading", { name: "所有對話" })).toBeVisible();
	await expect.element(page.getByRole("link", { name: /驗證結帳流程/ })).toBeVisible();
	await expect.element(region("獨立對話")).not.toBeInTheDocument();
	resolve();
	await expect.element(region("專案").getByRole("link", { name: /驗證結帳流程/ })).toBeVisible();
});
