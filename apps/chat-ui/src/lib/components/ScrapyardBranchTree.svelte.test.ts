// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import BranchTree from "./ScrapyardBranchTree.svelte";

const viewport = [innerWidth, innerHeight] as const;
afterEach(async () => {
	vi.unstubAllGlobals();
	await page.viewport(...viewport);
});
const button = (name: string | RegExp) =>
	page.getByRole("button", { name, exact: typeof name === "string" });
const open = button("分支導覽");
const dialog = page.getByRole("dialog", { name: "分支導覽" });

it("[context.tree] scopes branch navigation and quoted sources to the visible lineage and ignores stale responses", async () => {
	await page.viewport(1100, 800);
	const root = { id: crypto.randomUUID(), title: "原始需求" };
	const first = {
		id: crypto.randomUUID(),
		title: "第一代分支",
		branchFrom: { sessionId: root.id, sourceSeq: 41 },
	};
	const active = {
		id: crypto.randomUUID(),
		title: "目前的方案",
		branchFrom: { sessionId: first.id, sourceSeq: 8 },
	};
	const sibling = {
		id: crypto.randomUUID(),
		title: "替代方案",
		archived: true,
		branchFrom: { sessionId: first.id, sourceSeq: 6 },
	};
	const unrelated = { id: crypto.randomUUID(), title: "無關專案" };
	const sessions = [active, sibling, first, root, unrelated];
	const onselect = vi.fn();
	const quote = "/act <a href='https://example.invalid'>這是引用</a>";
	const payload = {
		sessionId: active.id,
		pending: false,
		totals: { auto: 0, manual: 0, overflow: 0, repair: 0 },
		branch: {
			inherited: 13,
			notes: [
				{ kind: "request", seq: 40, role: "user", sourceSessionId: root.id, text: quote },
				{
					kind: "decision",
					seq: 8,
					role: "assistant",
					sourceSessionId: first.id,
					text: "採用第一種設計",
				},
				{
					kind: "fact",
					seq: 42,
					role: "assistant",
					sourceSessionId: root.id,
					text: "越過上層分支點",
				},
				{ kind: "fact", seq: 9, role: "user", sourceSessionId: first.id, text: "超出父層範圍" },
				{ kind: "fact", seq: 3, role: "user", sourceSessionId: sibling.id, text: "兄弟摘要不可見" },
				{
					kind: "fact",
					seq: 1,
					role: "user",
					sourceSessionId: unrelated.id,
					text: "無關摘要不可見",
				},
			],
		},
	};
	const requests: string[] = [];
	const late = Promise.withResolvers<Response>();
	let staleSignal: AbortSignal | null | undefined;
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		requests.push(String(input));
		if (init?.body || (init?.method && init.method !== "GET") || init?.cache !== "no-store")
			throw Error("Expected read-only request");
		if (requests.length === 1)
			return Response.json({ error: "PRIVATE_IDENTIFIER" }, { status: 403 });
		if (requests.length === 2) return Response.json({ ...payload, sessionId: sibling.id });
		if (requests.length === 4) {
			staleSignal = init.signal;
			return late.promise;
		}
		return Response.json(payload);
	});
	const host = await render(BranchTree, { sid: unrelated.id, sessions, onselect });
	await expect.element(open).not.toBeInTheDocument();
	await host.rerender({ sid: root.id });
	await open.click();
	await expect.element(dialog).toHaveTextContent("這是原始對話");
	expect(dialog.element().textContent).not.toContain(unrelated.title);
	expect(requests).toEqual([]);
	await button(/第一代分支/).click();
	expect(onselect).toHaveBeenLastCalledWith(first.id);
	await host.rerender({ sid: active.id });
	await expect.element(button(/返回原對話/)).toBeVisible();
	expect(requests).toEqual([]);
	await open.click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("沒有權限");
	expect(dialog.element().textContent).not.toContain("PRIVATE_IDENTIFIER");
	const refresh = button("重新載入摘要");
	await refresh.click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("無法讀取來源摘要");
	expect(dialog.element().textContent).not.toContain(quote);
	await refresh.click();
	await expect.element(dialog).toHaveTextContent("已整理 13 組較早問答");
	await expect.element(dialog).toHaveTextContent(quote);
	await expect.element(dialog).toHaveTextContent("採用第一種設計");
	expect(dialog.element().textContent).not.toMatch(/越過上層|超出父層|兄弟摘要|無關摘要/);
	expect(dialog.element().querySelector("blockquote a")).toBeNull();
	expect(dialog.element().querySelectorAll("blockquote")).toHaveLength(2);
	await expect.element(button(/目前的方案/)).toHaveAttribute("aria-current", "page");
	await expect.element(button(/目前的方案/)).toBeDisabled();
	await expect.element(button(/替代方案/)).toHaveTextContent("已封存");
	await page.viewport(360, 740);
	expect(dialog.element().scrollWidth).toBeLessThanOrEqual(dialog.element().clientWidth);
	expect(refresh.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
	await refresh.click();
	await vi.waitFor(() => expect(staleSignal).toBeTruthy());
	await host.rerender({ sid: sibling.id });
	await vi.waitFor(() => expect(staleSignal?.aborted).toBe(true));
	late.resolve(Response.json(payload));
	await expect.element(dialog).not.toBeInTheDocument();
	await open.click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("無法讀取來源摘要");
	expect(dialog.element().textContent).not.toContain(quote);
	await userEvent.keyboard("{Escape}");
	await expect.element(open).toHaveFocus();
	await host.rerender({ sid: active.id, disabled: true });
	await expect.element(button(/返回原對話/)).toBeDisabled();
	await expect.element(open).toBeDisabled();
	await host.rerender({ disabled: false });
	await open.click();
	await expect.element(dialog).toHaveTextContent(quote);
	await button(/替代方案/).click();
	expect(onselect).toHaveBeenLastCalledWith(sibling.id);
	await host.rerender({ sessions: [active] });
	await button(/返回原對話/).click();
	expect(onselect).toHaveBeenLastCalledWith(first.id);
	expect(onselect).toHaveBeenCalledTimes(3);
	expect(requests).toEqual(
		[active, active, active, active, sibling, active].map(
			(s) => `/workspaces/api/sessions/${s.id}/context`,
		),
	);
});

it("[context.inherit] updates branch memory without clobbering other policy fields and refreshes on conflict", async () => {
	const root = { id: crypto.randomUUID() },
		active = { id: crypto.randomUUID(), branchFrom: { sessionId: root.id, sourceSeq: 8 } };
	const policy = { version: 5, profile: "compact", inherit: true, review: true };
	const data = {
		sessionId: active.id,
		policy,
		pending: false,
		totals: { auto: 0, manual: 0, overflow: 0, repair: 0 },
	};
	const fetcher = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json(data))
		.mockResolvedValueOnce(
			Response.json({ ...data, policy: { ...policy, version: 6, inherit: false } }),
		)
		.mockResolvedValueOnce(new Response(null, { status: 409 }))
		.mockResolvedValueOnce(Response.json(data));
	vi.stubGlobal("fetch", fetcher);
	await render(BranchTree, { sid: active.id, sessions: [root, active], onselect: vi.fn() });
	await open.click();
	await button("停用來源摘要").click();
	await expect.element(dialog).toHaveTextContent("已停用來源摘要");
	const [url, init] = fetcher.mock.calls[1];
	expect(url).toBe("/workspaces/api/sessions/" + active.id + "/context-policy");
	expect(init?.method).toBe("POST");
	expect(JSON.parse(String(init?.body))).toEqual({ ...policy, action: "set", inherit: false });
	await button("恢復來源摘要").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("設定已變更");
	await button("重新載入摘要").click();
	await expect.element(button("停用來源摘要")).toBeVisible();
});
