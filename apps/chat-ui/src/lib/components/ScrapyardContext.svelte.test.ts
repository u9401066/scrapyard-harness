// SPDX-License-Identifier: Apache-2.0
import { chatLabels } from "@scrapyard/client/presentation";
import type { ContextReport } from "@scrapyard/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import WorkspaceHost from "./__tests__/WorkspaceHost.svelte";
import ScrapyardContext from "./ScrapyardContext.svelte";

const viewport = [innerWidth, innerHeight] as const;
afterEach(async () => {
	vi.unstubAllGlobals();
	await page.viewport(...viewport);
});

it("[context.web] requests public measures on demand, handles actual compact receipts, and isolates sessions", async () => {
	await page.viewport(1280, 840);
	const sessions = ["原始工作區", "另一個專案"].map((title) => ({
		id: crypto.randomUUID(),
		title,
		repoId: "demo",
		updatedAt: Date.now(),
	}));
	const [first, second] = sessions;
	const report: ContextReport = {
		sessionId: first.id,
		pending: false,
		meter: {
			source: "llama-cpp",
			estimated: 4200,
			tokenized: 4285,
			actual: 4291,
			window: 16000,
			createdAt: 1,
		},
		reviewAvailable: true,
		review: {
			state: "accepted",
			calls: 2,
			used: 1,
			promptTokens: 390,
			completionTokens: 40,
			chargedTokens: 430,
		},
		policy: { profile: "balanced", inherit: true, version: 0 },
		totals: { auto: 7, manual: 2, overflow: 1, repair: 3 },
		latest: {
			mode: "auto",
			beforeTokens: 12500,
			afterTokens: 4000,
			windowTokens: 16000,
			reserveTokens: 1500,
			kept: 13,
			compacted: 9,
			evidence: 8,
			unavailable: 1,
			createdAt: Date.now(),
		},
	};
	const late = Promise.withResolvers<Response>();
	let delayed: AbortSignal | null | undefined;
	const reads: string[] = [];
	const writes: object[] = [];
	vi.stubGlobal(
		"EventSource",
		class {
			close() {}
		},
	);
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const path = String(input).replace("/workspaces/api/", "");
		if (path === "sessions?approvals=counts") return Response.json(sessions);
		if (path === "models") return Response.json({ data: [] });
		if (path.endsWith("/messages")) return Response.json({ messages: [], more: false });
		if (path.endsWith("/workbench"))
			return Response.json({
				controls: { paused: false },
				queue: [],
				approvals: [],
				nodes: 0,
				goals: [],
				proposals: [],
			});
		if (path.endsWith("/task-route"))
			return Response.json({
				status: "RUNNING",
				workflowMode: "ACT",
				steps: [],
				agentRuns: [],
			});
		if (path.endsWith("/checkpoints")) return Response.json([]);
		if (path === `sessions/${first.id}/context-policy` && init?.method === "POST") {
			const body = JSON.parse(String(init.body));
			if (body.action === "set" && body.review === true && body.version === 1)
				return Response.json({
					...report,
					policy: { version: 2, profile: "preserve", inherit: true, review: true },
				});
			if (body.action === "cancel" && body.requestSeq === 890)
				return Response.json({ ...report, skipped: "cancelled", pending: false });
			if (body.action === "set" && body.version === 0 && body.profile === "preserve")
				return Response.json({
					...report,
					policy: { profile: "preserve", inherit: true, version: 1 },
				});
			return Response.json({}, { status: 409 });
		}
		if (path === `sessions/${first.id}/compact` && init?.method === "POST") {
			writes.push(JSON.parse(String(init.body)));
			const queued = writes.length === 1 ? false : writes.length === 2 ? undefined : true;
			return Response.json({ sessionId: first.id, queued, rendered: "PRIVATE_PROJECTION" });
		}
		if (path.endsWith("/context")) {
			reads.push(path);
			if (path === `sessions/${second.id}/context`)
				return Response.json({
					sessionId: second.id,
					pending: false,
					totals: { auto: 0, manual: 0, overflow: 0, repair: 0 },
				});
			if (path !== `sessions/${first.id}/context`) throw Error("Unexpected context target");
			if (reads.length === 1)
				return Response.json({ error: "PRIVATE_DIAGNOSTIC" }, { status: 401 });
			if (reads.length === 2) return Response.json({ ...report, sessionId: second.id });
			if (reads.length === 3) return Response.json({ ...report, rawEvidence: "PRIVATE_EVIDENCE" });
			if (reads.length === 5) return Response.json({ ...report, skipped: "no-gain" });
			if (reads.length === 6)
				return Response.json({ ...report, pending: true, pendingRequest: 890 });
			if (reads.length === 7) {
				delayed = init?.signal;
				return late.promise;
			}
			return Response.json(report);
		}
		throw Error("Unexpected operation");
	});
	await render(WorkspaceHost);
	const button = (name: string) => page.getByRole("button", { name, exact: true });
	const open = page.getByText("上下文", { exact: true });
	const region = page.getByRole("region", { name: "上下文用量" });
	const refresh = button("重新整理上下文");
	const compact = button("壓縮上下文");
	const draft = page.getByPlaceholder("輸入開發需求或接續指令…");
	await draft.fill("尚未送出的主對話");
	await button(chatLabels.details).click();
	await button(chatLabels.board).click();
	await expect.element(open).toBeVisible();
	expect(reads).toEqual([]);
	await open.click();
	await expect.element(region).toHaveTextContent("沒有讀取或操作此對話的權限");
	await expect
		.element(region.getByRole("link", { name: "重新連線" }))
		.toHaveAttribute("href", `/workspaces/pair?session=${first.id}`);
	expect(region.element().textContent).not.toContain("PRIVATE_DIAGNOSTIC");
	await refresh.click();
	await expect.element(region).toHaveTextContent("無法讀取上下文");
	await refresh.click();
	await expect.element(region).toHaveTextContent("無法讀取上下文");
	expect(region.element().textContent).not.toContain("PRIVATE_EVIDENCE");
	await refresh.click();
	await expect.element(region).toHaveTextContent("12,500 → 4,000 tokens");
	await expect.element(region).toHaveTextContent("壓縮後占 25%");
	await expect.element(region).toHaveTextContent("估算 4,200 · 分詞 4,285 · 模型回報 4,291 tokens");
	await expect.element(region).toHaveTextContent("預留 1,500 tokens");
	await expect.element(region.getByRole("progressbar")).toHaveAttribute("max", "16000");
	await expect.element(region.getByRole("progressbar")).toHaveAttribute("value", "4000");
	await expect.element(region).toHaveTextContent("8 筆");
	await expect.element(region).toHaveTextContent("7 次");
	await expect.element(refresh).toHaveFocus();
	await compact.click();
	await expect.element(region).toHaveTextContent("未排入壓縮");
	expect(region.element().textContent).not.toContain("PRIVATE_PROJECTION");
	await compact.click();
	await expect.element(region).toHaveTextContent("無法確認壓縮是否排入");
	await expect.element(compact).toHaveAttribute("aria-disabled", "true");
	await refresh.click();
	await expect.element(region).toHaveTextContent("已保留原內容");
	await compact.click();
	await expect.element(region).toHaveTextContent("已排入壓縮");
	await expect.element(region).toHaveTextContent("下次執行");
	await expect.element(compact).toHaveFocus();
	await page.viewport(360, 740);
	await expect.element(region.getByRole("progressbar")).toBeVisible();
	expect(region.element().scrollWidth).toBeLessThanOrEqual(region.element().clientWidth);
	expect(compact.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
	await page.viewport(1280, 840);
	await refresh.click();
	await expect.element(compact).toHaveAttribute("aria-disabled", "true");
	expect(writes).toEqual([{}, {}, {}]);
	await button("取消排隊").click();
	await expect.element(region).toHaveTextContent("已取消排隊");
	await button("保留細節").click();
	await expect.element(button("保留細節")).toHaveAttribute("aria-pressed", "true");
	await expect.element(region).toHaveTextContent("近期回合預算加倍");
	await expect.element(region).toHaveTextContent("採用 1 次");
	await button("開啟背景覆核").click();
	await expect.element(button("關閉背景覆核")).toHaveAttribute("aria-pressed", "true");
	await button("還原預設").click();
	await expect.element(region).toHaveTextContent("設定或要求可能已變更");
	await refresh.click();
	await vi.waitFor(() => expect(delayed).toBeTruthy());
	await page.getByRole("link", { name: second.title }).click();
	await vi.waitFor(() => expect(delayed?.aborted).toBe(true));
	await button(chatLabels.details).click();
	await button(chatLabels.board).click();
	await expect.element(open).toBeVisible();
	expect(reads).toHaveLength(7);
	await open.click();
	await expect.element(region).toHaveTextContent("尚無壓縮前後的用量紀錄");
	late.resolve(Response.json(report));
	await page.viewport(360, 740);
	await expect.element(region).toHaveTextContent("尚無壓縮前後的用量紀錄");
	expect(region.element().textContent).not.toContain("12,500");
	expect(region.element().scrollWidth).toBeLessThanOrEqual(region.element().clientWidth);
	await page.viewport(1280, 840);
	await page.getByRole("link", { name: first.title }).click();
	await expect.element(draft).toHaveValue("尚未送出的主對話");
});

it("[context.planner] explains the numeric cap and a blocked dispatch on a narrow screen", async () => {
	await page.viewport(360, 740);
	const sid = crypto.randomUUID();
	const report: ContextReport = {
		sessionId: sid,
		pending: false,
		truncations: 1,
		streamInterruptions: 2,
		latestRejection: {
			kind: "output-limit",
			attempt: 1,
			limit: 3,
			outputTokens: 1024,
			nextOutputTokens: 1500,
		},
		retryStarted: true,
		totals: { auto: 0, manual: 0, overflow: 0, repair: 0 },
		plan: {
			phase: "edit",
			basis: "length",
			attempt: 2,
			inputSource: "provider",
			inputTokens: 1800,
			windowTokens: 16000,
			reserveTokens: 4096,
			maxTokens: 4096,
			remainingTokens: 3300,
			targetTokens: 2048,
			outputTokens: 1500,
			thinking: {
				level: "high",
				reasoningTokens: 1024,
				answerTokens: 476,
				observedTokens: 882,
				requestedCap: "llama-cpp",
			},
			limitedBy: "session",
		},
	};
	vi.stubGlobal(
		"fetch",
		vi
			.fn()
			.mockResolvedValueOnce(Response.json(report))
			.mockResolvedValueOnce(
				Response.json({
					...report,
					plan: {
						...report.plan,
						remainingTokens: 1800,
						outputTokens: 0,
						thinking: { level: "high", reasoningTokens: 0, answerTokens: 0 },
					},
				}),
			),
	);
	await render(ScrapyardContext, { sid, disabled: false });
	const group = page.getByRole("group", { name: "最近一次視窗規劃" });
	await expect.element(group).toHaveTextContent("單次輸出上限 1,500 tokens");
	await expect.element(group).toHaveTextContent("累計截斷 1 次，串流中斷 2 次");
	const rejected = page.getByRole("group", { name: "最近一次未完成的輸出" });
	await expect.element(rejected).toHaveTextContent("已規劃加量重試至 1,500 tokens");
	await expect.element(rejected).toHaveTextContent("未採用這次不完整的回覆");
	await expect.element(group).toHaveTextContent("對話預算限制");
	await expect.element(group).toHaveTextContent("預估推理 1,024，回答 476 tokens");
	await expect.element(group).toHaveTextContent("另向 llama.cpp 指定推理上限");
	await expect.element(group).toHaveTextContent("上次回報推理 882 tokens");
	await expect.element(group).toHaveTextContent("上次輸出遭截斷");
	await expect.element(group).toHaveTextContent("輸入模型回報 1,800");
	expect(group.element().scrollWidth).toBeLessThanOrEqual(group.element().clientWidth);
	await page.getByRole("button", { name: "重新整理上下文" }).click();
	await expect.element(group).toHaveTextContent("空間不足，未送出");
	await expect.element(rejected).not.toHaveTextContent("已規劃加量");
	await expect.element(group).not.toHaveTextContent("1,500");
});

it("[thinking.web] updates thinking without binding a repository or sending the chat draft", async () => {
	await page.viewport(360, 740);
	const id = crypto.randomUUID();
	const session = { id, title: "測試對話", repoId: null, updatedAt: Date.now() };
	const writes: unknown[] = [];
	const state = {
		sessionId: id,
		paused: false,
		thinkingLevel: "medium",
		thinkingBudgetBoostChars: 0,
		answerNowRequested: false,
		ultracode: false,
		queuedCount: 0,
	};
	vi.stubGlobal(
		"EventSource",
		class {
			close() {}
		},
	);
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const path = String(input).replace("/workspaces/api/", "");
		if (path === "sessions?approvals=counts") return Response.json([session]);
		if (path === "models") return Response.json({ data: [] });
		if (path.endsWith("/messages")) return Response.json({ messages: [], more: false });
		if (path === "sessions/" + id + "/controls") return Response.json(state);
		if (init?.method === "POST") {
			const body = JSON.parse(String(init.body));
			writes.push([path, body]);
			if (path.endsWith("/thinking")) state.thinkingLevel = body.level;
			if (path.endsWith("/more")) {
				state.thinkingLevel = "max";
				state.thinkingBudgetBoostChars = 8000;
			}
			return Response.json(state);
		}
		throw Error("Unexpected request");
	});
	await render(WorkspaceHost);
	const draft = page.getByPlaceholder("輸入訊息…");
	await draft.fill("保留草稿");
	await page.getByRole("button", { name: "更多對話工具" }).click();
	await page.getByText("思考強度", { exact: true }).click();
	const select = page.getByRole("combobox", { name: "一般對話思考強度" });
	await expect.element(select).toBeEnabled();
	await select.selectOptions("high");
	await expect.element(page.getByText("下一次回覆 · 高")).toBeVisible();
	await page.getByRole("button", { name: "增加思考預算" }).click();
	await expect.element(page.getByText("下一次回覆 · 最高 · 已加強")).toBeVisible();
	await expect.element(draft).toHaveValue("保留草稿");
	expect(writes).toEqual([
		["sessions/" + id + "/thinking", { level: "high" }],
		["sessions/" + id + "/thinking/more", {}],
	]);
	const panel = document.querySelector("#composer-tools")!;
	expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
});
it("[privacy.media] strips external images, video, posters and audio before rendering Markdown", async () => {
	const { processTokensSync } = await import("#lib/utils/marked");
	const renderText = (raw: string) =>
		processTokensSync(raw, [])
			.map((t) => (t.type === "text" ? t.html : ""))
			.join("");
	const html = renderText(
		'![圖](https://outside.invalid/pixel.png)\n\n![影片](//outside.invalid/a.mp4)\n\n<video poster="//outside.invalid/photo"><source src="https://outside.invalid/private"></video>\n\n<audio src="//outside.invalid/file"></audio>',
	);
	expect(html).not.toContain("outside.invalid");
	expect(html).not.toContain("src=");
	expect(renderText("![本機](/image.png)")).toContain('src="/image.png"');
	expect(renderText("[手動開啟](https://outside.invalid/)")).toContain('rel="noreferrer"');
});

it("[output.web] displays request limits and distinguishes incomplete SSE attempts without losing drafts or leaking them to another session", async () => {
	await page.viewport(320, 568);
	const sessions = ["改寫測試", "另一個對話"].map((title) => ({
		id: crypto.randomUUID(),
		title,
		repoId: null,
		updatedAt: Date.now(),
	}));
	let feed: { onmessage?: (event: MessageEvent) => void };
	const publish = (output: unknown) =>
		feed.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ output }) }));
	const plan = {
		phase: "chat",
		basis: "phase",
		attempt: 1,
		inputSource: "estimate",
		inputTokens: 600,
		windowTokens: 8192,
		reserveTokens: 512,
		maxTokens: 4096,
		targetTokens: 1024,
		outputTokens: 1024,
		limitedBy: "target",
	};
	const cut = {
		kind: "output-limit",
		attempt: 1,
		limit: 3,
		outputTokens: 1024,
		nextOutputTokens: 2048,
	};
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
		const path = String(input).replace("/workspaces/api/", "");
		if (path === "models") return Response.json({ data: [] });
		if (path === "sessions?approvals=counts") return Response.json(sessions);
		if (path.endsWith("/messages"))
			return Response.json({
				messages: path.includes(sessions[0]!.id)
					? [
							{ seq: 1, payload: { role: "user", content: "改寫這段程式的測試" } },
							{ seq: 2, payload: { role: "assistant", content: "private-partial", failed: true } },
						]
					: [],
				more: false,
			});
		throw Error(path);
	});
	await render(WorkspaceHost);
	const draft = page.getByPlaceholder("輸入訊息…");
	await draft.fill("保留草稿");
	await expect.element(page.getByText(chatLabels.failedReply)).toBeVisible();
	expect(document.body.innerText).not.toContain("private-partial");
	publish({ plan });
	const summary = page.getByLabelText("模型輸出紀錄");
	await expect.element(summary).toHaveTextContent("單次輸出上限 1,024 tokens");
	await expect.element(draft).toHaveFocus();
	await page.getByText("單次輸出上限 1,024 tokens").click();
	await draft.click();
	publish({ plan, latestRejection: cut, retryStarted: false });
	await expect.element(summary).toHaveTextContent("可加量重試至 2,048 tokens");
	publish({
		plan: { ...plan, attempt: 2, outputTokens: 2048 },
		latestRejection: cut,
		retryStarted: true,
	});
	await expect.element(summary).toHaveTextContent("已規劃加量重試至 2,048 tokens");
	await expect.element(summary).not.toHaveTextContent("成功");
	publish({ plan, latestRejection: { ...cut, nextOutputTokens: 1024, action: "narrow" } });
	await expect.element(summary).toHaveTextContent("縮小範圍重試");
	publish({
		plan,
		latestRejection: {
			...cut,
			kind: "stream-incomplete",
			action: "restart",
			nextOutputTokens: 1024,
		},
	});
	await expect.element(summary).toHaveTextContent("最近一次串流中斷 · 可重新產生");
	publish({ plan, latestRejection: { ...cut, attempt: 3, nextOutputTokens: null } });
	await expect.element(summary).toHaveTextContent("最近一次輸出截斷 · 無法再加量");
	expect(summary.element().hasAttribute("open")).toBe(true);
	expect(summary.element().scrollWidth).toBeLessThanOrEqual(summary.element().clientWidth + 1);
	await expect.element(draft).toHaveFocus();
	await expect.element(draft).toHaveValue("保留草稿");
	const staleFeed = feed!;
	publish(null);
	await expect.element(summary).toHaveTextContent("用量資料格式異常");
	await page.viewport(1280, 840);
	await page.getByRole("link", { name: sessions[1]!.title }).click();
	staleFeed.onmessage?.(
		new MessageEvent("message", { data: JSON.stringify({ output: { plan } }) }),
	);
	await expect.element(summary).not.toBeInTheDocument();
});
