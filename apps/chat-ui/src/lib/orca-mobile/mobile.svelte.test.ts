import { chatLabels } from "@scrapyard/client/presentation";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import WorkspaceHost from "../components/__tests__/WorkspaceHost.svelte";
import {
	bottomDrawerDragProgress,
	bottomDrawerOffset,
	bottomDrawerScrim,
	bottomDrawerTravel,
	shouldDismissBottomDrawer,
} from "./bottom-drawer-drag-motion";
import { currentSoftKeyboardHeight, subscribeSoftKeyboard } from "./keyboard-occlusion.web";
import MobileDiffReviewFilesSheet from "./MobileDiffReviewFilesSheet.svelte";

const button = (name: string | RegExp) =>
	page.getByRole("button", { name, exact: typeof name === "string" });
const original = { width: innerWidth, height: innerHeight };
beforeEach(async () => {
	await page.viewport(390, 844);
});
afterEach(async () => {
	vi.unstubAllGlobals();
	await page.viewport(original.width, original.height);
});

it("[mobile.shortcuts] opens the right project sections without subscribing to diagnostics until requested", async () => {
	const feeds: string[] = [];
	vi.stubGlobal(
		"EventSource",
		class {
			constructor(url: string) {
				feeds.push(url);
			}
			close() {}
		},
	);
	const data = new Map<string, unknown>([
		["models", { data: [] }],
		[
			"sessions?approvals=counts",
			[{ id: "chat", title: "Demo", repoId: "project", updatedAt: Date.now() }],
		],
		[
			"sessions/chat/task-route",
			{
				status: "WAITING_APPROVAL",
				workflowMode: "PLAN",
				agentRuns: [],
				steps: [{ id: "fix", title: "Fix", status: "BLOCKED" }],
			},
		],
		[
			"sessions/chat/workbench",
			{
				controls: { paused: false },
				queue: [],
				goals: [],
				proposals: [],
				nodes: 0,
				approvals: [{ id: "approval", tool: "terminal", summary: "Run tests" }],
			},
		],
		["sessions/chat/messages", { messages: [], more: false }],
		["sessions/chat/checkpoints", []],
	]);
	vi.stubGlobal("fetch", async (url: string) => {
		const path = url.replace("/workspaces/api/", "");
		if (!data.has(path)) throw new Error(`Unexpected API request ${url}`);
		return Response.json(data.get(path));
	});
	render(WorkspaceHost);
	await expect
		.element(button(`${chatLabels.chat}，2 項待核准`))
		.toHaveAttribute("aria-pressed", "true");
	await expect.element(button(`${chatLabels.board}，1 項受阻`)).toBeVisible();
	const composer = page.getByPlaceholder("輸入開發需求或接續指令…");
	await composer.fill("保留草稿");
	await button("更多").click();
	const dialog = page.getByRole("dialog", { name: "更多" });
	await expect.element(dialog).toBeVisible();
	await button("執行控制").click();
	await expect.element(dialog).not.toBeInTheDocument();
	await expect.element(page.getByText("增加思考預算")).toBeVisible();
	expect(feeds.some((url) => url.endsWith("/diagnostics"))).toBe(false);
	await button("更多").click();
	await button(chatLabels.diagnostics).click();
	await vi.waitFor(() =>
		expect(feeds.filter((url) => url.endsWith("/diagnostics"))).toHaveLength(1),
	);
	await button(`${chatLabels.chat}，2 項待核准`).click();
	await expect.element(composer).toHaveValue("保留草稿");
	await page.viewport(1024, 768);
	await expect.element(page.getByText("更多", { exact: true })).not.toBeVisible();
	await button(chatLabels.details).click();
	await expect.element(button(chatLabels.board)).toBeVisible();
});

it("[mobile.restore] reconnects the same workspace once after a cached page is restored and keeps the draft", async () => {
	const connections: { url: string; close: () => void }[] = [];
	vi.stubGlobal(
		"EventSource",
		class {
			constructor(url: string) {
				connections.push({ url, close: this.close });
			}
			close = vi.fn();
		},
	);
	vi.stubGlobal("fetch", async (url: string) => {
		switch (url.replace("/workspaces/api/", "")) {
			case "sessions?approvals=counts":
				return Response.json([{ id: "keep", title: "Demo", updatedAt: Date.now() }]);
			case "models":
				return Response.json({ data: [] });
			case "sessions/keep/messages":
				return Response.json({ messages: [], more: false });
			default:
				throw new Error(`Unexpected API request ${url}`);
		}
	});
	render(WorkspaceHost);
	const composer = page.getByPlaceholder("輸入訊息…");
	await composer.fill("回來繼續");
	expect(connections).toHaveLength(1);
	expect(connections[0].url).toContain("sessionId=keep");
	window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
	expect(connections[0].close).toHaveBeenCalledOnce();
	window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
	window.dispatchEvent(new PageTransitionEvent("pageshow"));
	expect(connections).toHaveLength(2);
	expect(connections[1].url).toBe(connections[0].url);
	await expect.element(composer).toHaveValue("回來繼續");
});

it("[mobile.files] compacts paths, searches decomposed names and restores the folded tree on clear", async () => {
	const files = ["apps/web/src/Cafe\u0301.ts", "apps/web/src/登入.ts", "README.md"];
	const choose = vi.fn();
	render(MobileDiffReviewFilesSheet, {
		files,
		current: files[1],
		inset: 0,
		onselect: choose,
		onclose: vi.fn(),
	});
	const folder = button("apps/web/src 2");
	await expect.element(button(files[1])).toHaveAttribute("aria-current", "true");
	await folder.click();
	await expect.element(button(files[0])).not.toBeInTheDocument();
	const query = page.getByRole("searchbox");
	await query.fill("CAFÉ");
	await button(files[0]).click();
	expect(choose).toHaveBeenCalledWith(files[0]);
	await query.fill("missing");
	await expect.element(page.getByText("沒有符合的檔案")).toBeVisible();
	await query.fill("");
	await expect.element(folder).toHaveAttribute("aria-expanded", "false");
	await expect.element(button(files[1])).not.toBeInTheDocument();
});

it("[mobile.keyboard] measures keyboard overlap without treating pinch zoom as typing and removes listeners", () => {
	const viewport = Object.assign(new EventTarget(), {
		scale: 1,
		offsetTop: 20,
		height: innerHeight - 260,
	});
	vi.stubGlobal("visualViewport", viewport);
	expect(currentSoftKeyboardHeight()).toBe(240);
	const show = vi.fn(),
		hide = vi.fn();
	const stop = subscribeSoftKeyboard(show, hide);
	viewport.dispatchEvent(new Event("scroll"));
	expect(show).toHaveBeenCalledWith(240, 0);
	viewport.scale = 2;
	viewport.dispatchEvent(new Event("resize"));
	expect(currentSoftKeyboardHeight()).toBe(0);
	expect(hide).toHaveBeenCalledOnce();
	stop();
	viewport.scale = 1;
	viewport.dispatchEvent(new Event("scroll"));
	expect(show).toHaveBeenCalledOnce();
});

it("[mobile.drawer] keeps short drags open and dismisses projected swipes and fast flicks", () => {
	const travel = bottomDrawerTravel(400, 800);
	const position = (pixels: number) =>
		bottomDrawerOffset(bottomDrawerDragProgress(pixels, travel), travel);
	expect(position(-20)).toBeCloseTo(-5);
	expect(shouldDismissBottomDrawer(position(40), 0, 400)).toBe(false);
	expect(shouldDismissBottomDrawer(position(170), 400, 400)).toBe(true);
	expect(shouldDismissBottomDrawer(position(5), 900, 400)).toBe(true);
	expect(bottomDrawerScrim(0, travel, 400)).toBe(0);
});
