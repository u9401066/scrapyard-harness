// SPDX-License-Identifier: Apache-2.0
import type { SideChat, SideChatRequest } from "@scrapyard/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import SideChatPanel from "./ScrapyardSideChat.svelte";

const viewport = [innerWidth, innerHeight] as const;
afterEach(async () => {
	await page.viewport(...viewport);
});
const button = (name: string) => page.getByRole("button", { name, exact: true });
const dialog = page.getByRole("dialog", { name: "側邊對話" });
const composer = page.getByRole("textbox", { name: "側問訊息" });
const history = page.getByRole("combobox", { name: "側問紀錄" });
type Ask = Omit<SideChatRequest, "sessionId">;

it("[side.web] retries the same side turn, restores the source and inserts only the selected answer", async () => {
	await page.viewport(1280, 830);
	const sid = crypto.randomUUID();
	const root = `sessions/${sid}/side-chats`;
	const onclose = vi.fn(),
		oninsert = vi.fn();
	const calls: Ask[] = [];
	const threads = new Map<string, SideChat>();
	const selected = {
		sessionId: sid,
		sideId: crypto.randomUUID(),
		sourceSeq: 4,
		excerpt: "IDE 選取內容",
		turns: [{ messageId: crypto.randomUUID(), question: "前一次側問", answer: "原有答案" }],
	};
	threads.set(selected.sideId, selected);
	let mismatch = false;
	const api = async <T>(path: string, body?: object): Promise<T> => {
		if (!body) {
			if (path === root)
				return [...threads.values()].map((t) => ({
					sideId: t.sideId,
					sessionId: sid,
					title: t.turns[0].question,
				})) as T;
			const t = [...threads.values()].find((t) => path === `${root}/${t.sideId}`);
			if (!t) throw Error("Unexpected path");
			return { ...t, sessionId: mismatch ? crypto.randomUUID() : sid } as T;
		}
		expect(path).toBe(root);
		const request = body as Ask;
		calls.push({ ...request });
		if (calls.length === 1) throw Error("Private failure");
		const { sideId, previousTurns, content, messageId, sourceSeq, excerpt } = request;
		const turns = threads.get(sideId)?.turns ?? [];
		expect(previousTurns).toBe(turns.length);
		const answer = previousTurns ? "追問已收到" : "**請先確認** 執行目錄。";
		const reply = {
			sessionId: sid,
			sideId,
			sourceSeq,
			excerpt,
			turns: [...turns, { question: content, answer, messageId }],
		};
		threads.set(sideId, reply);
		return reply as T;
	};
	const panel = await render(SideChatPanel, {
		sid,
		sourceSeq: 12,
		initial: "目前進度？",
		api,
		oninsert,
		onclose,
	});
	await expect.element(dialog).toBeVisible();
	await expect.element(page.getByRole("alert")).toHaveTextContent("未收到側問回覆");
	await expect.element(composer).toHaveValue("目前進度？");
	expect(dialog.element().textContent).not.toContain("Private failure");
	expect(calls[0]).toEqual({
		content: "目前進度？",
		sourceSeq: 12,
		excerpt: "",
		previousTurns: 0,
		sideId: expect.any(String),
		messageId: expect.any(String),
	});
	await button("重試側問").click();
	await expect.element(page.getByText("請先確認", { exact: true })).toBeVisible();
	expect(calls[1]).toEqual(calls[0]);
	expect(oninsert).not.toHaveBeenCalled();
	await composer.fill("接著呢？");
	await button("送出側問").click();
	await expect.element(page.getByText("追問已收到", { exact: true })).toBeVisible();
	expect(calls[2]).toMatchObject({ sideId: calls[0].sideId, sourceSeq: 12, previousTurns: 1 });
	expect(calls[2].messageId).not.toBe(calls[0].messageId);
	await button("新增側問").click();
	await composer.fill("未送出的草稿");
	mismatch = true;
	await history.selectOptions(selected.sideId);
	await expect.element(page.getByRole("alert")).toHaveTextContent("無法開啟");
	await expect.element(page.getByText("原有答案")).not.toBeInTheDocument();
	mismatch = false;
	await history.selectOptions(selected.sideId);
	await expect.element(page.getByText("原有答案")).toBeVisible();
	await composer.fill("繼續 IDE 側問");
	await button("送出側問").click();
	await expect.element(page.getByText("追問已收到")).toBeVisible();
	expect(calls[3]).toMatchObject({
		sideId: selected.sideId,
		sourceSeq: 4,
		excerpt: "IDE 選取內容",
		previousTurns: 1,
	});
	await button("新增側問").click();
	await expect.element(composer).toHaveValue("未送出的草稿");
	await button("關閉側邊對話").click();
	await vi.waitFor(() => expect(onclose).toHaveBeenCalledOnce());
	await panel.unmount();
	await page.viewport(360, 700);
	await render(SideChatPanel, { sid, sourceSeq: undefined, initial: "", api, oninsert, onclose });
	await expect.element(composer).toBeDisabled();
	await history.selectOptions(calls[0].sideId);
	await expect.element(page.getByText("追問已收到")).toBeVisible();
	await expect.element(composer).toBeEnabled();
	expect(dialog.element().scrollWidth).toBeLessThanOrEqual(dialog.element().clientWidth);
	await button("插入主草稿").nth(0).click();
	await vi.waitFor(() => expect(onclose).toHaveBeenCalledTimes(2));
	expect(oninsert).toHaveBeenCalledExactlyOnceWith("**請先確認** 執行目錄。");
	expect(calls).toHaveLength(4);
});
