// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import WorkspaceHost from "./__tests__/WorkspaceHost.svelte";

const button = (name: string) =>
	page.getByRole(/^(停用|啟用)/.test(name) ? "switch" : "button", { name, exact: true });
const desktop = [innerWidth, innerHeight] as const;
const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
afterEach(async () => {
	vi.unstubAllGlobals();
	await page.viewport(...desktop);
});
function setup(fail = false, withMessages = false, external = false) {
	const actions: Record<string, unknown>[] = [];
	const a = crypto.randomUUID(),
		b = crypto.randomUUID();
	const flow = {
		sessionId: id,
		planSeq: 21,
		mode: "PLAN",
		nodes: [
			{
				id: a,
				title: "準備元件",
				verification: "建置成功",
				dependencies: [],
				waiting: [],
				status: "PENDING",
				attempt: 0,
				gate: { held: false, version: 0 },
				depth: 0,
			},
			{
				id: b,
				title: "驗證介面",
				verification: "執行元件測試",
				dependencies: [a],
				waiting: [a],
				status: "PENDING",
				attempt: 0,
				gate: { held: false, version: 0 },
				depth: 1,
			},
		],
		notes: [] as Record<string, unknown>[],
		capabilities: [],
		mcp: { enabled: 0, connected: 0, failed: 0 },
	};
	const reads: string[] = [];
	const current = {
		disabled: [] as string[],
		profile: "balanced",
		strategy: "inherit",
		minimal: false,
		editor: "auto",
	};
	const shelf = {
		sessionId: id,
		revision: "a".repeat(64),
		catalog: "b".repeat(64),
		current,
		items: [] as { id: string; title: string; catalog: string; spec: typeof current }[],
		controls: [{ name: "scrapyard-code-search", tools: ["code_search.search"] }],
		roles: [
			{ name: "coder", tools: ["code_search.search", "filesystem.read_file", "terminal.exec"] },
		],
		minimalTools: ["filesystem.read_file", "code_search.search"],
	};
	let policy = {
		version: 0,
		profile: "balanced",
		inherit: true,
		recall: false,
		pins: [] as number[],
	};
	let plugin = true,
		mcp = true,
		skillPending = false,
		checked = false;
	vi.stubGlobal(
		"EventSource",
		class {
			close() {}
		},
	);
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const path = String(input).replace("/workspaces/api/", "");
		if (path === "sessions" && init?.body) {
			actions.push(JSON.parse(String(init.body)));
			return Response.json({}, { status: 503 });
		}
		if (path === "workspace/projects/work") {
			const body = JSON.parse(String(init?.body));
			actions.push(body);
			return Response.json({
				items: [
					{
						objective: "測試帳戶",
						acceptance: "只驗證初始版本",
						members: [
							{ sessionId: "different", repoId: "api", sha: "d".repeat(40), environments: [] },
							{
								sessionId: id,
								repoId: "api",
								sha: "a".repeat(40),
								environments: [
									{ version: 2, recipe: "test", seconds: 60, receipt: null },
									{
										version: 1,
										recipe: "build-test",
										seconds: 90,
										receipt: { sha: "a".repeat(40), stage: "passed", ms: 1234, at: 10000 },
									},
								],
							},
						],
					},
				],
			});
		}
		if (path === "workspace/workflow") {
			const cmd = JSON.parse(String(init?.body));
			if (cmd.action !== "read") {
				actions.push(cmd);
				const node = flow.nodes.find((n) => n.id === cmd.taskId);
				if (node && cmd.action === "gate") {
					node.gate = { held: cmd.held, version: actions.length };
					return Response.json(flow);
				}
				if (
					node?.status !== "PENDING" &&
					!(node?.status === "BLOCKED" && cmd.retryFor === node.attempt + 1)
				)
					return Response.json({}, { status: 409 });
				const item = flow.notes.find((n) => n.id === cmd.id);
				const next = {
					id: cmd.id,
					taskId: cmd.taskId,
					version: actions.length,
					author: "WEB",
					retryFor: cmd.retryFor,
					text: cmd.text ?? item?.text,
					audience: cmd.audience ?? item?.audience,
					receipts: [],
					withdrawn: cmd.action === "withdraw",
				};
				if (item) Object.assign(item, next);
				else flow.notes.push(next);
			}
			return Response.json(flow);
		}
		if (path === "workspace/assembly") {
			const body = JSON.parse(String(init?.body));
			actions.push(body);
			const round = (step: number, seq: number) => ({
				seq,
				step,
				agentRunId: a,
				role: "coder",
				recipeRevision: 4,
				configurationRevision: 7,
				limit: 2,
				status: "completed",
				verification: "unknown",
				unavailable: step === 2 ? 1 : 0,
				tools: [
					{
						name: "code_search.search",
						available: true,
						selected: true,
						submitted: step < 3,
						...(step === 3 ? { excluded: "revoked" } : {}),
						...(step === 2 ? { revoked: true } : {}),
						requested: step < 3 ? 1 : 0,
						started: step === 1 ? 1 : 0,
						returned: step === 1 ? 1 : 0,
						failed: 0,
						blocked: 0,
					},
				],
			});
			return Response.json(
				body.role === "coder"
					? {
							sessionId: id,
							before: body.before ? null : 24,
							rounds: body.before ? [round(1, 12)] : [round(3, 36), round(2, 24)],
						}
					: { sessionId: b, before: null, rounds: [round(1, 12)] },
			);
		}
		if (path === "workspace/recipes") {
			const input = JSON.parse(String(init?.body));
			if (input.action !== "list") {
				actions.push(input);
				if (input.revision !== shelf.revision) return Response.json({}, { status: 409 });
				if (input.action === "save")
					shelf.items = [
						{
							id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
							catalog: shelf.catalog,
							title: input.title,
							spec: input.spec,
						},
					];
				if (input.action === "apply") {
					shelf.current = shelf.items[0]!.spec;
					plugin = !shelf.current.disabled.length;
				}
				if (input.action === "delete") shelf.items = [];
				shelf.revision = (actions.length + 1).toString().repeat(64);
			}
			return Response.json(shelf);
		}
		if (path === "models") return Response.json({ data: [] });
		if (path === "sessions?approvals=counts")
			return Response.json([{ id, title: "修正登入", repoId: "api", updatedAt: Date.now() }]);
		if (path === "sessions/" + id + "/messages")
			return Response.json({
				messages: withMessages
					? [
							{ seq: 8, payload: { role: "assistant", content: "已檢查訂單" } },
							{ seq: 10, payload: { role: "assistant", content: "執行失敗", failed: true } },
						]
					: [],
				more: false,
			});
		if (path.endsWith("/side-chats")) {
			if (!init?.body) return Response.json([]);
			const body = JSON.parse(String(init.body));
			actions.push(body);
			return Response.json({
				...body,
				sessionId: id,
				turns: [{ messageId: body.messageId, question: body.content, answer: "側問答案" }],
			});
		}
		if (path.endsWith("/chat")) actions.push({ main: true });
		if (path.endsWith("/task-route"))
			return Response.json({
				workflowMode: "PLAN",
				status: "RUNNING",
				steps: flow.nodes,
				agentRuns: [],
			});
		if (path.endsWith("/workbench"))
			return Response.json({
				controls: { paused: false },
				approvals: [],
				queue: [],
				proposals: [],
				nodes: 0,
				goals: null,
			});
		if (path.endsWith("/checkpoints")) return Response.json([]);
		if (path === "sessions/" + id + "/context" || path === "sessions/" + id + "/context-policy") {
			if (init?.body) {
				const { action, ...body } = JSON.parse(String(init.body));
				actions.push({ action, ...body });
				policy = { ...body, version: policy.version + 1 };
			}
			return Response.json({
				sessionId: id,
				policy,
				totals: { auto: 0, manual: 0, overflow: 0, repair: 0 },
				pending: false,
				...(policy.recall
					? { memory: [{ group: 1, question: 2, answer: 4, title: "前次驗證", brief: "保留幣別" }] }
					: {}),
			});
		}
		if (!path.startsWith("workspace/integrations")) throw new Error("Unexpected endpoint");
		const payload = JSON.parse(String(init?.body ?? "{}"));
		const sessionId =
			payload.sessionId ?? new URL(path, "https://example.test/").searchParams.get("sessionId");
		if (init?.method === "POST") {
			actions.push(payload);
			if (payload.action === "set-plugin") plugin = payload.enabled;
			if (payload.action === "set-mcp") mcp = payload.enabled;
			if (payload.action === "activate-skill") skillPending = true;
			if (payload.action === "check-mcp") checked = true;
		} else reads.push(path);
		if (fail) {
			fail = false;
			return Response.json({ error: "private exception text" }, { status: 503 });
		}
		return Response.json({
			sessionId,
			canActivate: !!sessionId,
			assembly: {
				previews: [
					{
						agent: "coder",
						trace: {
							visible: [],
							signals: [{ intent: "debug", source: "objective", negative: false }],
							decisions: [
								{
									plugin: "scrapyard-code-search",
									rule: { plugin: "scrapyard-code-search", role: "verifier", intent: "debug" },
									reason: "role",
									tools: [],
								},
							],
						},
					},
				],
				recent: [
					{
						role: "coder",
						seq: 5,
						trace: {
							visible: ["code_search.search"],
							signals: [],
							decisions: [
								{
									plugin: "scrapyard-code-search",
									reason: "selected",
									tools: ["code_search.search"],
								},
							],
						},
					},
				],
				blocks: [
					...(external
						? [
								{
									name: "custom-notes",
									layer: "extension",
									maturity: "unknown",
									interfaces: ["skill"],
								},
							]
						: []),
					{
						name: "scrapyard-core",
						layer: "core",
						maturity: "candidate",
						interfaces: ["agent", "tool"],
					},
					{
						name: "scrapyard-code-search",
						layer: "extension",
						maturity: "experimental",
						interfaces: ["tool", "skill", "mcp"],
					},
				],
				attempts: sessionId
					? [{ role: "coder", tool: "code_search.search", returned: 3, failed: 1, blocked: 0 }]
					: [],
				strategies: sessionId
					? [{ role: "coder", strategy: "brief", steps: 2, measured: 1, cached: 41, input: 125 }]
					: [],
				failures: sessionId ? 1 : 0,
				recovered: 0,
				minimal: false,
			},
			plugins: [
				...(external ? [{ name: "custom-notes", version: "1.0.0", skills: 1, mcp: 0 }] : []),
				{ name: "scrapyard-code-search", version: "0.9.0", skills: 1, mcp: 1 },
				{ name: "scrapyard-core", version: "1.0.0", skills: 0, mcp: 0 },
			],
			pluginControls: [
				{ name: "scrapyard-code-search", enabled: plugin, tools: ["code_search.search"] },
			],
			tools: [
				{
					name: "code_search.search",
					owners: ["scrapyard-code-search"],
					registered: true,
					group: "search",
					readOnly: true,
				},
			],
			modelRoutes: [{ agent: "coder", route: "coder", model: "demo-model", fallback: true }],
			agents: [
				{
					name: "coder",
					role: "coder",
					provider: "scrapyard-core",
					eligible: plugin ? ["code_search.search"] : [],
					selected: plugin && payload.objective ? ["code_search.search"] : [],
					blocked: [{ name: "git.commit", reason: "role" }],
				},
				{
					name: "explorer",
					role: "explorer",
					provider: "scrapyard-core",
					eligible: [],
					selected: [],
					blocked: [],
				},
			],
			issues: [],
			skills: [
				{
					name: "find-symbol",
					pending: skillPending,
					description: "定位工作樹中的函式",
					source: "scrapyard-code-search",
				},
			],
			mcp: [
				{
					id: "search/docs",
					plugin: "scrapyard-code-search",
					transport: "stdio",
					status: checked ? "connected" : "idle",
					tools: checked ? ["lookup_docs"] : [],
					enabled: mcp,
				},
			],
			hooks: [{ phase: "pre_tool_use", matcher: "apply_patch", builtIn: true }],
			hookStatus: sessionId ? "ready" : "no-project",
		});
	});
	render(WorkspaceHost);
	return { actions, reads, shelf, flow };
}
it("[settings.plugins] scopes tool access to one session, requires confirmation and preserves the draft", async () => {
	await page.viewport(1120, 820);
	const { actions, reads } = setup();
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("保留草稿");
	expect(reads).toHaveLength(0);
	await button("工作區設定").click();
	const search = page.getByRole("searchbox", { name: "搜尋所有能力" });
	await search.fill("code_search.search");
	await expect.element(page.getByText("scrapyard-core", { exact: true })).not.toBeInTheDocument();
	await page.getByText("scrapyard-code-search", { exact: true }).click();
	await expect.element(page.getByText("code_search.search", { exact: true })).toBeVisible();
	await button("停用 scrapyard-code-search 的工具").click();
	await button("取消").click();
	expect(actions).toEqual([]);
	await button("停用 scrapyard-code-search 的工具").click();
	await button("確認停用").click();
	await expect.element(button("啟用 scrapyard-code-search 的工具")).toBeVisible();
	expect(actions).toEqual([
		{
			action: "set-plugin",
			name: "scrapyard-code-search",
			sessionId: id,
			enabled: false,
			approved: true,
		},
	]);
	await button("關閉工作區設定").click();
	await expect.element(draft).toHaveValue("保留草稿");
	await button("工作區設定").click();
	await expect.element(button("啟用 scrapyard-code-search 的工具")).toBeVisible();
	expect(reads).toEqual(Array(2).fill("workspace/integrations?sessionId=" + id));
	await page.getByLabelText("設定範圍").selectOptions("catalog");
	await expect.element(button("啟用 scrapyard-code-search 的工具")).not.toBeInTheDocument();
	expect(reads.at(-1)).toBe("workspace/integrations");
});
it("[settings.integrations] recovers from a failed catalog, inspects hooks and confirms skill and MCP actions on mobile", async () => {
	await page.viewport(360, 740);
	const { actions } = setup(true);
	await button("對話清單").click();
	await button("工作區設定").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("無法讀取");
	await expect.element(page.getByText("private exception text")).not.toBeInTheDocument();
	await button("重試").click();
	await button("Hooks").click();
	await expect.element(page.getByText("apply_patch", { exact: true })).toBeVisible();
	await button("技能").click();
	await button("加入 find-symbol").click();
	await button("確認加入").click();
	await expect.element(page.getByText(/已加入技能/)).toBeVisible();
	await expect.element(page.getByText("待套用")).toBeVisible();
	await button("MCP 伺服器").click();
	await button("檢查 search/docs 連線").click();
	expect(actions).toHaveLength(1);
	await button("確認連線").click();
	await expect.element(page.getByText("lookup_docs", { exact: true })).toBeVisible();
	await button("停用 search/docs").click();
	await button("確認停用").click();
	await expect.element(button("啟用 search/docs")).toBeVisible();
	expect(actions).toEqual([
		{
			action: "activate-skill",
			sessionId: id,
			source: "scrapyard-code-search",
			name: "find-symbol",
			approved: true,
		},
		{ action: "check-mcp", id: "search/docs", sessionId: id, approved: true },
		{ action: "set-mcp", sessionId: id, id: "search/docs", enabled: false, approved: true },
	]);
	const panel = page.getByRole("dialog").element();
	expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
});
it("[settings.roles] previews the actual route on demand and shows selected tools and denial reasons", async () => {
	await page.viewport(1120, 820);
	const { actions } = setup();
	await button("工作區設定").click();
	await button("Agent 角色").click();
	await page.getByLabelText("任務描述").fill("搜尋程式碼");
	await button("預覽路由").click();
	await expect.element(page.getByText("已選用 1 項工具")).toBeVisible();
	await page.getByText("coder", { exact: true }).click();
	await expect.element(page.getByText("demo-model")).toBeVisible();
	await expect.element(page.getByText("角色限制")).toBeVisible();
	expect(actions).toEqual([{ action: "preview", sessionId: id, objective: "搜尋程式碼" }]);
});
it("[side.composer] confines /btw to the last valid turn and inserts only on request", async () => {
	await page.viewport(1120, 820);
	const { actions } = setup(false, true);
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill(" /btw 這是什麼？");
	await button("送出").click();
	await expect.element(page.getByText("側問答案")).toBeVisible();
	expect(actions).toMatchObject([{ sourceSeq: 8, content: "這是什麼？", previousTurns: 0 }]);
	await button("插入主草稿").click();
	await expect.element(draft).toHaveValue("側問答案");
	await button("更多對話工具").click();
	await button("側邊提問").click();
	await button("關閉側邊對話").click();
	await expect.element(draft).toHaveValue("側問答案");
	expect(actions).toHaveLength(1);
});
it("[side.empty] keeps the original question when there is no visible source", async () => {
	await page.viewport(1120, 820);
	const { actions } = setup();
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("/btw 還需要哪些證據？");
	await button("送出").click();
	await expect.element(page.getByText("請先在主對話傳送一則訊息，再使用側邊提問。")).toBeVisible();
	await expect.element(draft).toHaveValue("/btw 還需要哪些證據？");
	expect(actions).toEqual([]);
});

it("[lab.compare] isolates a local removal, shows offline evidence and saves versioned memory choices", async () => {
	await page.viewport(1080, 810);
	const { actions } = setup();
	await button("工作區設定").click();
	await button("實驗室").click();
	await page.getByRole("checkbox", { name: "移除 scrapyard-code-search" }).click();
	await expect.element(page.getByText("少了 1 項可用工具")).toBeVisible();
	await expect.element(page.getByText("摘要加回查")).toBeVisible();
	await expect.element(page.getByText("41 / 125")).toBeVisible();
	await expect.element(button("儲存對話策略")).toBeDisabled();
	expect(actions).toHaveLength(0);
	await page.getByRole("combobox", { name: "閱讀策略" }).selectOptions("adaptive");
	await page.getByRole("checkbox", { name: "回查本對話的舊問答" }).click();
	await button("儲存對話策略").click();
	await button("釘選回答 4").click();
	await expect.element(button("取消釘選回答 4")).toBeVisible();
	expect(actions).toMatchObject([
		{ version: 0, strategy: "adaptive", recall: true },
		{ version: 1, pins: [4] },
	]);
});

it("[assembly.graph] connects declared blocks, switches roles, previews a route and applies a confirmed session change without losing its history or draft", async () => {
	await page.viewport(1420, 930);
	const { actions } = setup(false, false, true);
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("尚未送出的想法");
	await button("工作區選單").click();
	await button("Agent 組裝圖").click();
	const node = button("檢視 scrapyard-code-search");
	await button("檢視 custom-notes").click();
	await expect.element(page.getByText("這個外掛沒有直接註冊模型工具。")).toBeVisible();
	await expect
		.element(page.getByRole("switch", { name: "停用此對話的外掛工具" }))
		.not.toBeInTheDocument();
	await node.click();
	await vi.waitFor(() => expect(document.querySelectorAll(".map .wires path")).toHaveLength(3));
	await expect.element(page.getByText("回傳 3 · 失敗 1 · 阻擋 0", { exact: true })).toBeVisible();
	const role = page.getByRole("combobox", { name: "組裝角色" });
	await expect.element(page.getByText("工具呼叫 6 → 3 次")).toBeVisible();
	await role.selectOptions("explorer");
	await expect.element(node).toHaveAttribute("data-state", "unavailable");
	await role.selectOptions("coder");
	await page.getByRole("textbox", { name: "組裝任務" }).fill("find symbols");
	await button("預覽路由").click();
	await expect.element(node).toHaveAttribute("data-state", "routed");
	await button("停用此對話的外掛工具").click();
	expect(actions).toHaveLength(1);
	await button("確認停用").click();
	await expect.element(node).toHaveAttribute("data-state", "disabled");
	expect(actions[1]).toEqual({
		action: "set-plugin",
		name: "scrapyard-code-search",
		enabled: false,
		sessionId: id,
		approved: true,
	});
	await expect.element(page.getByText("回傳 3 · 失敗 1 · 阻擋 0", { exact: true })).toBeVisible();
	await page.viewport(380, 800);
	await button("檢視 scrapyard-core").click();
	const panel = document.querySelector(".settings .scroll")!;
	expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
	await button("關閉工作區設定").click();
	await expect.element(draft).toHaveValue("尚未送出的想法");
});

it("[assembly.compare] takes the selected role and plugin to a read-only ablation without changing permissions", async () => {
	await page.viewport(1300, 910);
	const { actions } = setup();
	await button("工作區選單").click();
	await button("Agent 組裝圖").click();
	await button("檢視 scrapyard-code-search").click();
	await page.getByRole("combobox", { name: "組裝角色" }).selectOptions("explorer");
	await button("移除試驗").click();
	await expect.element(page.getByRole("combobox", { name: "試驗角色" })).toHaveValue("explorer");
	await expect
		.element(page.getByRole("checkbox", { name: "移除 scrapyard-code-search" }))
		.toBeChecked();
	await expect.element(page.getByText("少了 0 項可用工具")).toBeVisible();
	expect(actions).toHaveLength(0);
});

it("[recipes.web] saves a draft as a project recipe, confirms application, and removes the preset without changing the session", async () => {
	await page.viewport(1300, 920);
	const { actions, shelf } = setup();
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("保留這段草稿");
	await button("工作區選單").click();
	await button("Agent 組裝圖").click();
	await button("管理配方").click();
	const toggle = page.getByRole("switch", { name: "程式碼搜尋", exact: true });
	await toggle.click();
	await page.getByRole("combobox", { name: "配方閱讀策略" }).selectOptions("adaptive");
	await expect.element(page.getByText("3 → 2", { exact: true })).toBeVisible();
	await page.getByRole("textbox", { name: "新配方名稱" }).fill("小型任務");
	await button("儲存配方").click();
	await button("套用至對話").click();
	await button("取消").click();
	expect(actions).toHaveLength(1);
	expect(shelf.current.disabled).toEqual([]);
	await button("套用至對話").click();
	await button("確認套用").click();
	await expect.element(page.getByText("已套用至目前對話。")).toBeVisible();
	expect(shelf.current).toMatchObject({
		strategy: "adaptive",
		disabled: ["scrapyard-code-search"],
	});
	await page.viewport(390, 855);
	await button("刪除配方").click();
	await button("確認刪除").click();
	await expect.element(page.getByText("已刪除配方，對話設定維持不變。")).toBeVisible();
	expect(shelf.current.disabled).toHaveLength(1);
	const panel = document.querySelector(".settings .scroll")!;
	expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
	await button("關閉工作區設定").click();
	await expect.element(draft).toHaveValue("保留這段草稿");
});
it("[recipes.stale] keeps an obsolete recipe draft from overwriting another client", async () => {
	await page.viewport(1150, 900);
	const { shelf } = setup();
	await button("工作區設定").click();
	await button("Agent 配方").click();
	await page.getByRole("textbox", { name: "新配方名稱" }).fill("測試");
	shelf.revision = "d".repeat(64);
	await button("儲存配方").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("重新讀取");
	expect(shelf.items).toHaveLength(0);
	await button("重新讀取配方").click();
	await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
});

it("[workflow.chart] visits the dependency chart, keeps node drafts, edits and withdraws future guidance", async () => {
	await page.viewport(1310, 900);
	const { actions, flow } = setup();
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("未送出的對話");
	await button("工作詳情").click();
	const note = page.getByRole("textbox", { name: "節點說明" });
	await note.fill("準備草稿");
	await page
		.getByRole("region", { name: "任務相依圖" })
		.getByRole("button", { name: /驗證介面/ })
		.click();
	await expect.element(note).toHaveValue("");
	await page.getByRole("combobox", { name: "交付對象" }).selectOptions("verifier");
	await note.fill("核對邊界");
	await button("排入指引").click();
	await expect.element(button("編輯")).toBeVisible();
	expect(actions[0]).toMatchObject({
		taskId: flow.nodes[1]!.id,
		audience: "verifier",
		text: "核對邊界",
	});
	await button("編輯").click();
	await note.fill("重新核對");
	await button("儲存修改").click();
	await expect.element(page.getByText("重新核對", { exact: true })).toBeVisible();
	const accept = vi.spyOn(window, "confirm").mockReturnValue(true);
	await button("撤回").click();
	accept.mockRestore();
	await expect.element(page.getByText("已撤回", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: /^01 待處理 準備元件/ }).click();
	await expect.element(note).toHaveValue("準備草稿");
	await button("關閉面板").click();
	await expect.element(draft).toHaveValue("未送出的對話");
});
it("[workflow.checkpoint] distinguishes recovered results from a blocked continuation on mobile", async () => {
	await page.viewport(390, 850);
	const { flow, actions } = setup();
	flow.mode = "ACT";
	Object.assign(flow.nodes[0]!, { status: "DONE", attempt: 1, checkpoint: "recovered" });
	Object.assign(flow.nodes[1]!, {
		status: "BLOCKED",
		attempt: 1,
		checkpoint: "drift",
		waiting: [],
	});
	await button("工作流程").click();
	await page.getByRole("button", { name: /已復原提交.*準備元件/ }).click();
	await expect.element(page.getByText(/中斷後已核對提交收據/)).toBeVisible();
	await page.getByRole("button", { name: /工作樹待核對.*驗證介面/ }).click();
	await expect.element(page.getByText(/已暫停同一工作樹的派工/)).toBeVisible();
	await expect.element(button("排入下次重試")).toBeVisible();
	const panel = document.querySelector(".workflow")!;
	expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
	expect(actions).toHaveLength(0);
});
it("[workflow.lock] rejects an in-flight edit and retains the unsent note on mobile", async () => {
	await page.viewport(390, 850);
	const { flow } = setup();
	await page.getByRole("button", { name: "任務看板", exact: true }).first().click();
	await button("工作流程與預排指引").click();
	await page.getByRole("textbox", { name: "節點說明" }).fill("不要送入執行中任務");
	flow.nodes[0]!.status = "IN_PROGRESS";
	await button("排入指引").click();
	await expect.element(page.getByText(/無法確認流程狀態/)).toBeVisible();
	await button("重新整理").click();
	await expect.element(page.getByText(/未送出 · 不要送入執行中任務/)).toBeVisible();
	expect(flow.notes).toHaveLength(0);
	const panel = document.querySelector(".workflow")!;
	expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
});

it("[workflow.review] draws actual edges, holds dispatch during editing and explicitly queues a retry brief", async () => {
	await page.viewport(1250, 900);
	const { actions, flow } = setup();
	await button("工作詳情").click();
	await button("暫緩派工").click();
	await expect.element(button("解除暫緩")).toBeVisible();
	await button("展開面板").click();
	await vi.waitFor(() => expect(document.querySelectorAll(".wires path")).toHaveLength(1));
	const input = page.getByRole("textbox", { name: "節點說明" });
	await input.fill("暫緩期間保留");
	await expect.element(button("解除暫緩")).toBeDisabled();
	await button("排入指引").click();
	const accept = vi.spyOn(window, "confirm").mockReturnValue(true);
	await button("解除暫緩").click();
	accept.mockRestore();
	await expect.element(button("暫緩派工")).toBeVisible();
	expect(actions[2]).toMatchObject({ held: false, version: 1 });
	Object.assign(flow.nodes[0]!, { status: "BLOCKED", attempt: 1 });
	await button("重新整理").click();
	await expect.element(button("排入下次重試")).toBeVisible();
	expect(page.getByRole("button", { name: "編輯", exact: true }).query()).toBeNull();
	await input.fill("重試才用");
	await button("排入下次重試").click();
	await expect.element(page.getByText("僅供第 2 次派工")).toBeVisible();
	expect(actions[3]).toMatchObject({ action: "add", retryFor: 2, text: "重試才用" });
});

it("[desk.split] keeps the conversation and both drafts while inspecting a plan, switching panels or expanding it", async () => {
	await page.viewport(1440, 900);
	setup(false, true);
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("未送出對話");
	await button("工作詳情").click();
	await expect.element(draft).toBeVisible();
	const note = page.getByRole("textbox", { name: "節點說明" });
	await note.fill("未送出指引");
	await button("展開面板").click();
	await expect.element(draft).not.toBeVisible();
	await expect.element(page.getByText("能力檢查", { exact: true })).toBeVisible();
	await button("並排顯示").click();
	await button("程式碼變更").click();
	await expect.element(page.getByText(/Agent 產生 checkpoint/)).toBeVisible();
	await expect.element(draft).toBeVisible();
	await button("工作流程").click();
	await expect.element(note).toHaveValue("未送出指引");
	await button("關閉面板").click();
	await expect.element(draft).toHaveValue("未送出對話");
	await button("工作詳情").click();
	await expect.element(note).toHaveValue("未送出指引");
});
it("[desk.commands] filters with the keyboard, respects composition and opens a setting without submitting or discarding a draft", async () => {
	await page.viewport(1360, 900);
	const { actions } = setup();
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("未送出內容");
	const shortcut = () =>
		window.dispatchEvent(
			new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }),
		);
	shortcut();
	const input = page.getByRole("combobox", { name: "搜尋快速操作" });
	await input.fill("mcp");
	const enter = (isComposing: boolean) =>
		input.element().dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "Enter",
				isComposing,
				bubbles: true,
				cancelable: true,
			}),
		);
	enter(true);
	await expect.element(input).toBeVisible();
	enter(false);
	await expect.element(button("檢查 search/docs 連線")).toBeVisible();
	shortcut();
	await expect.element(input).not.toBeInTheDocument();
	await button("關閉工作區設定").click();
	await expect.element(draft).toHaveValue("未送出內容");
	expect(actions).toEqual([]);
});
it("[desk.mobile] reaches the workflow and command picker directly on a phone without losing the conversation", async () => {
	await page.viewport(360, 800);
	setup();
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("手機草稿");
	await button("工作流程").click();
	await expect.element(page.getByRole("textbox", { name: "節點說明" })).toBeVisible();
	await expect.element(draft).not.toBeVisible();
	await button("快速操作").click();
	const search = page.getByRole("combobox", { name: "搜尋快速操作" });
	await search.fill("變更");
	expect(
		getComputedStyle(page.getByRole("dialog", { name: "快速操作" }).element()).backgroundColor,
	).not.toBe("rgba(0, 0, 0, 0)");
	await page.getByRole("option", { name: /程式碼變更/ }).click();
	await expect.element(page.getByText(/Agent 產生 checkpoint/)).toBeVisible();
	await button("專案對話").click();
	await expect.element(draft).toHaveValue("手機草稿");
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
});

it("[desk.reuse] confirms a pinned plan and retries the exact request without sending chat or approvals", async () => {
	await page.viewport(1400, 880);
	const { actions } = setup();
	await button("工作詳情").click();
	const accept = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
	try {
		await button("重用流程").click();
		expect(actions).toHaveLength(0);
		const draft = page.getByRole("textbox", { name: "節點說明" });
		await draft.fill("先保留這一筆");
		await button("重用流程").click();
		await expect.element(page.getByText(/請先保存或清空/)).toBeVisible();
		expect(actions).toHaveLength(0);
		await draft.fill("");
		await button("重用流程").click();
		await expect.element(page.getByRole("alert")).toHaveTextContent("HTTP 503");
		await button("重用流程").click();
		expect(actions).toHaveLength(2);
		expect(actions[0]).toEqual({
			reuseWorkflow: { sessionId: id, requestId: expect.any(String), planSeq: 21 },
		});
		expect(actions[1]).toEqual(actions[0]);
	} finally {
		accept.mockRestore();
	}
});
it("[desk.jump] searches a task and opens its own inspector while the message draft remains available", async () => {
	await page.viewport(1400, 880);
	const { actions, flow } = setup();
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("先不要送");
	await button("快速操作").click();
	await page.getByRole("combobox", { name: "搜尋快速操作" }).fill("驗證介面");
	await page.getByRole("option", { name: "驗證介面" }).click();
	await expect.element(page.getByRole("heading", { name: "驗證介面" })).toBeVisible();
	await page.getByRole("textbox", { name: "節點說明" }).fill("檢查");
	await button("排入指引").click();
	expect(actions[0]).toMatchObject({ action: "add", taskId: flow.nodes[1]!.id });
	await expect.element(draft).toHaveValue("先不要送");
});

it("[desk.verify] reads only on demand and separates plan expectations from the linked baseline receipt", async () => {
	await page.viewport(1380, 840);
	const { actions } = setup();
	await button("工作詳情").click();
	await expect.element(button("驗證")).toBeVisible();
	expect(actions).toEqual([]);
	await button("驗證").click();
	await expect.element(page.getByText("基準驗證通過")).toBeVisible();
	await expect.element(page.getByText("尚無執行紀錄")).toBeVisible();
	await expect
		.element(page.getByLabelText("驗證證據").getByText("執行元件測試", { exact: true }))
		.toBeVisible();
	expect(actions).toEqual([{ action: "read" }]);
	await button("關閉面板").click();
	await button("工作詳情").click();
	await expect.element(button("驗證")).toHaveAttribute("aria-pressed", "true");
});

it("[desk.catalog] finds the owning plugin, skill, MCP and agent tools with one scoped read", async () => {
	await page.viewport(1200, 850);
	const { actions, reads } = setup();
	await button("工作區設定").click();
	const search = page.getByRole("searchbox", { name: "搜尋所有能力" });
	await search.fill("scrapyard-code-search");
	await button("技能 · 1").click();
	await expect.element(page.getByText("find-symbol", { exact: true })).toBeVisible();
	await button("MCP 伺服器 · 1").click();
	await expect.element(page.getByText("search/docs", { exact: true })).toBeVisible();
	await search.fill("git.commit");
	await button("Agent 角色 · 1").click();
	await expect.element(page.getByText("coder", { exact: true })).toBeVisible();
	await button("清除搜尋").click();
	await expect.element(page.getByText("explorer", { exact: true })).toBeVisible();
	expect(actions).toEqual([]);
	expect(reads).toHaveLength(1);
});

it("[desk.phone] opens verification from More, returns to the same workflow and preserves both drafts", async () => {
	await page.viewport(390, 844);
	const { actions } = setup();
	const chat = page.getByPlaceholder("輸入開發需求或接續指令…");
	await chat.fill("手機對話");
	await button("工作流程").click();
	const instructions = page.getByRole("textbox", { name: "節點說明" });
	await instructions.fill("先檢查資料");
	await button("更多").click();
	await button("驗證").click();
	await expect.element(page.getByText("基準驗證通過")).toBeVisible();
	await button("工作流程").click();
	await expect.element(instructions).toHaveValue("先檢查資料");
	await button("專案對話").click();
	await expect.element(chat).toHaveValue("手機對話");
	expect(actions).toEqual([{ action: "read" }]);
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
});

it("[recipes.conditions] explains preview and previous model tools separately, reviews a conditional recipe before applying", async () => {
	await page.viewport(1366, 880);
	const { shelf } = setup();
	await button("工作區選單").click();
	await button("Agent 組裝圖").click();
	await button("檢視 scrapyard-code-search").click();
	await expect.element(page.getByText("預覽 · 角色不符")).toBeVisible();
	await expect.element(page.getByText("最近送模 · 已選用 · code_search.search")).toBeVisible();
	await button("管理配方").click();
	await page.getByText("外掛啟動條件", { exact: false }).first().click();
	await page.getByLabelText("啟動角色").selectOptions("verifier");
	await page.getByLabelText("任務條件").selectOptions("verify");
	await page.getByRole("textbox", { name: "新配方名稱" }).fill("驗證工具");
	await button("儲存配方").click();
	await button("套用至對話").click();
	await expect
		.element(page.getByRole("dialog", { name: /套用配方/ }))
		.toHaveTextContent("自動路由 → 驗證 · 測試審查");
	expect(shelf.current).not.toHaveProperty("conditions");
	await button("確認套用").click();
	await expect.element(page.getByText("已套用至目前對話。")).toBeVisible();
	expect(shelf.current).toMatchObject({
		conditions: [{ plugin: "scrapyard-code-search", role: "verifier", intent: "verify" }],
	});
	await page.viewport(390, 850);
	await button("移除條件 scrapyard-code-search").click();
	await expect.element(button("套用至對話")).toBeDisabled();
	await button("還原草稿").click();
	await expect.element(page.getByLabelText("啟動角色")).toHaveValue("verifier");
});

it("[assembly.history.web] compares real submissions with the preview on mobile, pages earlier and rejects a mismatched conversation", async () => {
	await page.viewport(1280, 850);
	const { actions } = setup();
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("保留逐回合草稿");
	await button("工作區選單").click();
	await button("Agent 組裝圖").click();
	await page.getByRole("textbox", { name: "組裝任務" }).fill("find symbols");
	await button("預覽路由").click();
	await button("查看逐回合紀錄").click();
	const panel = page.getByRole("region", { name: "逐回合組裝紀錄" });
	await expect.element(panel.getByText("僅預覽選用 · 本次執行已撤權")).toBeVisible();
	await expect.element(panel.getByText("已完成 · 無驗收結論")).toBeVisible();
	await page.viewport(320, 568);
	await page.getByRole("combobox", { name: "回查送模回合" }).selectOptions("24");
	await expect.element(panel.getByText(/回應前已撤權.*請求 1.*執行 0/)).toBeVisible();
	const viewport = document.querySelector(".settings .scroll")!;
	expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth);
	await button("更早的回合").click();
	await expect.element(panel.getByText(/已送模.*執行 1.*成功回傳 1/)).toBeVisible();
	expect(actions.at(-1)).toEqual({ sessionId: id, role: "coder", before: 24 });
	await button("更新至最新回合").click();
	await expect.element(panel.getByText("僅預覽選用 · 本次執行已撤權")).toBeVisible();
	await page.getByRole("checkbox", { name: "所有角色" }).click();
	await expect.element(panel.getByRole("alert")).toBeVisible();
	await expect.element(panel.getByText(/執行 1.*成功回傳 1/)).not.toBeInTheDocument();
	await page.getByRole("combobox", { name: "組裝角色" }).selectOptions("explorer");
	await expect.element(panel).not.toBeInTheDocument();
	await button("關閉工作區設定").click();
	await expect.element(draft).toHaveValue("保留逐回合草稿");
});
