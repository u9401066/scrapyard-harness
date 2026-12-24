// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import { loadWorkbench } from "#lib/utils/orcaRenderer";
import type { Renderer, WorkbenchHost } from "#lib/utils/orcaWorkbench";
import { navigation } from "./__tests__/appMocks";
import WorkspaceHost from "./__tests__/WorkspaceHost.svelte";

vi.mock("#lib/utils/orcaRenderer", () => ({ loadWorkbench: vi.fn() }));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetAllMocks();
});

function workspace(mode: "PLAN" | "ACT" = "ACT") {
	let dispatch: WorkbenchHost["dispatch"];
	let last: WorkbenchHost["projection"];
	const projects = [
		{ id: crypto.randomUUID(), name: "商店平台", repoIds: ["demo", "web"], sessionIds: [] },
		{ id: crypto.randomUUID(), name: "資料平台", repoIds: ["demo"], sessionIds: [] },
	];
	const catalog = vi.fn<() => Response | Promise<Response>>(() => Response.json(projects));
	let source: { onmessage?: (event: MessageEvent) => void; onerror?: () => void };
	const dispose = vi.fn();
	const writes: unknown[] = [];
	const renderer: Renderer = {
		contract: 1,
		mount(element, initial, send) {
			const root = element.attachShadow({ mode: "open" });
			root.replaceChildren(document.createElement("slot"));
			dispatch = send;
			last = initial;
			return {
				update(next) {
					last = next;
				},
				dispose,
			};
		},
	};
	vi.mocked(loadWorkbench).mockResolvedValue(renderer);
	vi.stubGlobal(
		"EventSource",
		class {
			constructor() {
				source = this;
			}
			onmessage?: (event: MessageEvent) => void;
			close = vi.fn();
		},
	);
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const path = String(input).split("/workspaces/api/")[1]!;
		if (path === "workspace/projects/navigation") return catalog();
		if (path === "workspace/tasks") return Response.json({ tasks: [], groups: [] });
		if (path === "workspace/projects") return Response.json({ projects: [] });
		if (path === "workspace/projects/work") return Response.json({ projects, items: [] });
		const pending = mode === "PLAN";
		if (path === "models") return Response.json({ data: [] });
		if (path === "sessions?approvals=counts")
			return Response.json([
				{
					id: "sample",
					repoId: "demo",
					title: "Current",
					updatedAt: 1,
					plan: { summary: "Check one file." },
					worktreePath: "private-path",
					status: pending ? "WAITING_APPROVAL" : "RUNNING",
				},
			]);
		if (path.endsWith("/task-route"))
			return Response.json({
				planSeq: 15,
				status: pending ? "WAITING_APPROVAL" : "RUNNING",
				workflowMode: mode,
				steps: [
					{
						id: "file",
						title: "Check file",
						verification: "Read it",
						status: pending ? "PENDING" : "DONE",
					},
				],
				agentRuns: [],
			});
		if (path.endsWith("/workbench"))
			return Response.json({ controls: { paused: false }, approvals: [] });
		if (path.endsWith("/checkpoints")) return Response.json([]);
		if (path.includes("/messages"))
			return Response.json({
				messages: [
					{ seq: 1, payload: { role: "user", content: "Private task" } },
					{
						seq: 2,
						payload: {
							role: "assistant",
							content:
								"Draft PlanSpec\n\nSession ID: `sample`\n\nCheck one file.\nPlan #15 · /approve 15 · /reject 15\n- Check file\n  Verify: Read it",
						},
					},
				],
				more: false,
			});
		if (path === "sessions/sample/terminal/inspect") {
			writes.push(JSON.parse(String(init?.body)));
			return Response.json({
				sessionId: "sample",
				planSeq: 15,
				probe: "runtime",
				node: "v24.0.1",
				durationMs: 12,
			});
		}
		throw new Error(path);
	});
	return {
		writes,
		dispose,
		projects,
		catalog,
		refresh() {
			source.onmessage?.(new MessageEvent("message", { data: '{"projectCatalog":true}' }));
		},
		reconnect() {
			source.onerror?.();
			source.onmessage?.(new MessageEvent("message", { data: '{"catalog":true}' }));
		},
		get snapshot() {
			return last;
		},
		send(intent: Parameters<WorkbenchHost["dispatch"]>[0], id?: string) {
			dispatch(intent, id);
		},
	};
}

it("[orca.navigation] opens only a listed project and leaves the current draft intact across catalog failures", async () => {
	const ui = workspace();
	const first = Promise.withResolvers<Response>();
	ui.catalog.mockReturnValueOnce(first.promise);
	render(WorkspaceHost, { orca: true });
	await vi.waitFor(() => expect(ui.snapshot?.ready).toBe(true));
	expect(ui.snapshot.projectsLoading).toBe(true);
	expect(ui.snapshot.projectsUnavailable).toBe(false);
	expect(ui.snapshot.sessions[0]?.id).toBe("sample");
	first.resolve(Response.json(ui.projects));
	await vi.waitFor(() => expect(ui.snapshot.projects).toEqual(ui.projects));
	expect(ui.snapshot.projectsLoading).toBe(false);
	expect(ui.snapshot.sessions[0]?.updatedAt).toBe(1);
	const composer = page.getByPlaceholder("輸入開發需求或接續指令…");
	await composer.fill("保留我的草稿");
	ui.send("projects", crypto.randomUUID());
	const stale = Promise.withResolvers<Response>();
	ui.catalog.mockReturnValueOnce(stale.promise);
	ui.refresh();
	ui.catalog.mockReturnValueOnce(Response.json([{ ...ui.projects[0], objective: "private" }]));
	ui.refresh();
	await vi.waitFor(() => expect(ui.snapshot.projectsUnavailable).toBe(true));
	expect(ui.snapshot.projects).toEqual([]);
	expect(JSON.stringify(ui.snapshot)).not.toContain("private");
	ui.send("projects", ui.projects[1]!.id);
	await expect.element(composer).toHaveFocus();
	await expect.element(composer).toHaveValue("保留我的草稿");
	await expect.element(page.getByRole("dialog", { name: "專案管理" })).not.toBeInTheDocument();
	ui.projects[1]!.name = "更新平台";
	ui.reconnect();
	await vi.waitFor(() => expect(ui.snapshot.projects).toEqual(ui.projects));
	stale.resolve(Response.json([]));
	await stale.promise;
	ui.send("projects", ui.projects[1]!.id);
	await expect.element(page.getByRole("dialog", { name: "專案管理" })).toBeVisible();
	await expect.element(page.getByLabelText("目前專案")).toHaveValue(ui.projects[1]!.id);
	expect(ui.snapshot.projectsUnavailable).toBe(false);
	expect(ui.snapshot.projects).toEqual(ui.projects);
	expect(navigation.replaceState).toHaveBeenLastCalledWith(
		"/orca?view=projects&project=" + ui.projects[1]!.id,
		expect.anything(),
	);
	expect(ui.writes).toEqual([]);
});

it("[orca.shell] projects summaries without paths or transcripts and preserves the mounted composer when switching surfaces", async () => {
	const ui = workspace();
	render(WorkspaceHost, { orca: true });
	await vi.waitFor(() => expect(ui.snapshot?.ready).toBe(true));
	expect(JSON.stringify(ui.snapshot)).not.toMatch(/private-path|Private task|Draft PlanSpec/);
	expect(ui.snapshot.progress).toEqual({ done: 1, total: 1 });
	await expect.element(page.getByText("步驟已完成", { exact: true })).toBeVisible();
	const composer = page.getByPlaceholder("輸入開發需求或接續指令…");
	await composer.fill("尚未送出的草稿");
	const original = composer.element();
	ui.send("select", "unknown");
	ui.send("lightweight");
	await vi.waitFor(() =>
		expect(document.querySelector('[aria-label="工作區選單"]')).not.toBeNull(),
	);
	expect(ui.dispose).toHaveBeenCalledOnce();
	expect(composer.element()).toBe(original);
	await expect.element(composer).toHaveValue("尚未送出的草稿");
	expect(navigation.replaceState).toHaveBeenLastCalledWith(
		"/workspaces?session=sample",
		expect.anything(),
	);
	expect(ui.writes).toEqual([]);
});

it("[orca.fallback] fails back to Chat UI on renderer mismatch and keeps the exact plan available for review", async () => {
	const ui = workspace("PLAN");
	vi.mocked(loadWorkbench).mockResolvedValue({ contract: 2, mount: vi.fn() });
	render(WorkspaceHost, { orca: true });
	await expect.element(page.getByText(/Orca 工作台無法載入/)).toBeVisible();
	await expect.element(page.getByText("原始規劃訊息")).toBeVisible();
	await expect.element(page.getByRole("button", { name: "核准計畫" })).toBeVisible();
	await vi.waitFor(() =>
		expect(document.querySelector('[aria-label="工作區選單"]')).not.toBeNull(),
	);
	await page.getByText("原始規劃訊息").click();
	await expect.element(page.getByText(/Draft PlanSpec/)).toBeVisible();
	expect(ui.writes).toEqual([]);
});

it("[orca.console] never runs on opening the terminal and binds explicit inspection to the current plan", async () => {
	const ui = workspace();
	render(WorkspaceHost, { orca: true });
	await vi.waitFor(() => expect(ui.snapshot?.ready).toBe(true));
	ui.send("terminal");
	const inspect = page.getByRole("button", { name: "Node 版本" });
	await expect.element(inspect).toBeVisible();
	expect(ui.writes).toEqual([]);
	await inspect.click();
	await expect.element(page.getByText("Node v24.0.1 · 12 ms")).toBeVisible();
	expect(ui.writes).toEqual([{ probe: "runtime", planSeq: 15 }]);
	await page.getByRole("button", { name: "關閉工作樹終端" }).click();
	await expect.element(inspect).not.toBeInTheDocument();
});
