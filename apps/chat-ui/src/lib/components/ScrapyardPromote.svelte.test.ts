// SPDX-License-Identifier: Apache-2.0

import { promoteChatSchema } from "@scrapyard/protocol";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import ScrapyardPromote from "./ScrapyardPromote.svelte";

it("[desk.promote.multi] reviews the exact summary and immutable pins, preserving the primary chat and imported reference", async () => {
	const session = crypto.randomUUID();
	const project = crypto.randomUUID();
	const projects = [
		{ repoId: "ui", provider: "github", head: "a".repeat(40) },
		{ repoId: "api", provider: "gitlab", head: "b".repeat(40) },
	];
	const onjoined = vi.fn(async () => {});
	const onimport = vi.fn();
	const actions: object[] = [];
	const props = {
		api: async <T>(path: string, data?: object): Promise<T> => {
			if (path === "workspace/projects") return structuredClone({ projects }) as T;
			expect(path).toBe("workspace/projects/work");
			if ((data as { action?: string })?.action === "read") return { projects: [], items: [] } as T;
			const input = promoteChatSchema.parse(data);
			actions.push(input);
			return {
				projects: [{ id: project, name: "商店" }],
				items: [
					{
						id: input.id,
						projectId: project,
						objective: input.objective,
						members: [{ repoId: "shop", sessionId: session }],
					},
				],
			} as T;
		},
		source: {
			id: session,
			throughSeq: 3,
			quotes: [{ seq: 1, by: "我", content: "不帶入先前討論" }],
			suggested: "統一結帳",
		},
		onimport,
		onjoined,
		onclose: vi.fn(),
		onbind: vi.fn(async () => {}),
		addedRepo: "",
	};
	const mounted = await render(ScrapyardPromote, props);
	const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
	await click("從零建立");
	await page.getByLabelText("新專案名稱").fill("商店");
	await page.getByLabelText("儲存庫名稱").fill("shop");
	await page.getByLabelText("驗收條件", { exact: true }).fill("兩種付款都能完成");
	await page.getByText(/協作儲存庫 · 已選/).click();
	await page.getByLabelText("加入 api").click();
	await page.getByLabelText("api 獨立規劃").click();
	await click("加入 GitHub");
	expect(onimport).toHaveBeenCalledWith("github");
	projects[1]!.head = "e".repeat(40);
	projects.push({ repoId: "docs", provider: "github", head: "d".repeat(40) });
	await mounted.rerender({ ...props, addedRepo: "docs" });
	await expect.element(page.getByLabelText("加入 docs")).toBeChecked();
	await expect.element(page.getByLabelText("docs 獨立規劃")).not.toBeChecked();
	const brief = page.getByRole("checkbox", { name: /README/ });
	await expect.element(brief).not.toBeChecked();
	await brief.click();
	const preview = page.getByLabelText("README.md 預覽");
	await expect.element(preview).toHaveTextContent(/統一結帳.*兩種付款都能完成/);
	await expect.element(preview).not.toHaveTextContent("不帶入先前討論");
	expect(actions).toEqual([]);
	await click("確認轉為專案");
	await vi.waitFor(() =>
		expect(onjoined).toHaveBeenCalledWith(session, "商店", "統一結帳", project),
	);
	expect(actions).toEqual([
		{
			id: expect.any(String),
			action: "promote",
			sessionId: session,
			throughSeq: 3,
			approved: true,
			target: { kind: "fresh", repoId: "shop", name: "商店", includeBrief: true },
			objective: "統一結帳",
			acceptance: "兩種付款都能完成",
			companions: [
				{ repoId: "api", sha: "b".repeat(40), referenceOnly: false },
				{ repoId: "docs", sha: "d".repeat(40), referenceOnly: true },
			],
		},
	]);
});
