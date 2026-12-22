// SPDX-License-Identifier: Apache-2.0
import type { WorkspaceWorkbench } from "@scrapyard/protocol";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import ScrapyardOperations from "./ScrapyardOperations.svelte";

it("[harness2.web] separates trial results, worktree promotion and transfer on a narrow screen", async () => {
	const size = [innerWidth, innerHeight] as const;
	const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
	try {
		await page.viewport(360, 810);
		const sid = crypto.randomUUID();
		const state: WorkspaceWorkbench = {
			controls: {
				sessionId: sid,
				paused: false,
				thinkingLevel: "medium",
				thinkingBudgetBoostChars: 0,
				answerNowRequested: false,
				ultracode: false,
				queuedCount: 0,
			},
			nodes: 0,
			approvals: [],
			goals: null,
			queue: [],
			proposals: [],
			refinement: {
				mode: "sequential",
				k: 1,
				comparison: "no-gain",
				selectedLane: 0,
				supported: [],
				trials: (["reference", "invariant", "domain", "compose"] as const).map((phase) => ({
					phase,
					tactics: phase === "domain" ? ["boundary"] : [],
					lane: 0,
					tokens: 1000,
					ms: 1980,
					failures: phase === "domain" ? 1 : 0,
					outcome: phase === "domain" ? "verifier-rejected" : "approved",
				})),
			},
		};
		const operate = vi
			.fn()
			.mockRejectedValueOnce(new Error("review branch already exists"))
			.mockResolvedValue({ branchName: "review/v2", commitSha: "aa551234567890", filesChanged: 1 });
		render(ScrapyardOperations, {
			sid,
			state,
			mode: "ACT",
			status: "RUNNING",
			blocked: false,
			operate,
		});
		await page.getByText("Harness² · 3 / 4 次通過").click();
		const list = page.getByRole("list", { name: "最近一次任務比較" });
		await expect.element(list).toHaveTextContent("驗證未過");
		await expect.element(list).toHaveTextContent("邊界檢查");
		await expect.element(page.getByText(/4,000 tokens/)).toBeVisible();
		await expect.element(page.getByText(/已寫回隔離工作樹/)).toBeVisible();
		await expect.element(page.getByText(/未達改善門檻/)).toBeVisible();
		await expect.element(page.getByText(/沒有足夠證據/)).toBeVisible();
		expect(operate).not.toHaveBeenCalled();
		await page.getByText(/工作區與同步/).click();
		const land = page.getByRole("button", { name: "建立審查分支" });
		await land.click();
		expect(operate).not.toHaveBeenCalled();
		await land.click();
		await expect.element(page.getByRole("alert")).toHaveTextContent("分支已存在");
		await page.getByLabelText("審查分支名稱").fill("review/v2");
		await land.click();
		expect(operate).toHaveBeenLastCalledWith("git/land", { branchName: "review/v2" }, "POST");
		await expect
			.element(page.getByRole("status"))
			.toHaveTextContent("review/v2 · aa551234 · 1 個檔案。尚未推送");
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
	} finally {
		confirm.mockRestore();
		await page.viewport(...size);
	}
});
