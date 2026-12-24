// SPDX-License-Identifier: Apache-2.0
import type { IdeNode, IdePresence, WorkspaceWorkbench } from "@scrapyard/protocol";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import ScrapyardOperations from "./ScrapyardOperations.svelte";

it("[nodes.sync] requires explicit reselection when a pinned patch node vanishes", async () => {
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
		nodes: 2,
		approvals: [],
		goals: null,
		goalVerifiers: [],
		queue: [],
		proposals: [],
	};
	const local: IdeNode = {
		key: crypto.randomUUID(),
		location: "local",
		tools: ["patch"],
		languages: [],
		latencyMs: null,
		last: null,
		active: null,
	};
	const remote: IdeNode = { ...local, key: crypto.randomUUID(), location: "remote" };
	const ide: IdePresence = { viewers: 2, remoteViewers: 1, node: "local", pool: [local, remote] };
	const operate = vi.fn().mockResolvedValue({ synced: true });
	const host = await render(ScrapyardOperations, {
		sid,
		ide,
		state,
		mode: "PLAN",
		status: "RUNNING",
		blocked: false,
		operate,
	});
	await page.getByText(/工作區與同步 · 2 個 IDE 節點/).click();
	const target = page.getByLabelText("同步節點");
	const sync = page.getByRole("button", { name: "同步變更至 VS Code" });
	await expect.element(sync).toBeDisabled();
	await host.rerender({ mode: "ACT" });
	await target.selectOptions(remote.key);
	await host.rerender({ ide: { ...ide, pool: [local, { ...remote, active: "command" }] } });
	await expect.element(sync).toBeDisabled();
	await expect.element(page.getByText(/忙碌中/)).toBeVisible();
	await host.rerender({ ide: { ...ide, pool: [local, { ...remote, tools: ["diagnostics"] }] } });
	await expect.element(sync).toBeDisabled();
	await expect.element(page.getByText(/不支援「套用變更」/)).toBeVisible();
	await host.rerender({ ide });
	await sync.click();
	expect(operate).toHaveBeenLastCalledWith("node/sync", { target: remote.key }, "POST");
	await host.rerender({ ide: { ...ide, pool: [local] } });
	await expect.element(sync).toBeDisabled();
	await expect.element(page.getByText(/指定節點已離線/)).toBeVisible();
	await host.rerender({ ide });
	await expect.element(sync).toBeDisabled();
	expect(operate).toHaveBeenCalledTimes(1);
	await target.selectOptions("");
	operate.mockResolvedValueOnce({ synced: true, current: true });
	await sync.click();
	await expect.element(page.getByText("工作樹已一致，未重複套用")).toBeVisible();
	expect(operate).toHaveBeenLastCalledWith("node/sync", {}, "POST");
	await host.rerender({ ide: undefined });
	await expect.element(sync).toBeDisabled();
	expect(operate).toHaveBeenCalledTimes(2);
});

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
			goalVerifiers: [],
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
		const panel = await render(ScrapyardOperations, {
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
		const sync = page.getByRole("button", { name: "同步變更至 VS Code" });
		await expect.element(sync).toBeDisabled();
		await panel.rerender({ ide: { viewers: 1, remoteViewers: 1, node: null } });
		await expect.element(sync).toBeDisabled();
		await panel.rerender({ ide: { viewers: 1, remoteViewers: 1, node: "remote" } });
		await expect.element(sync).toBeEnabled();
		await panel.rerender({ ide: undefined, state: { ...state, nodes: 1 } });
		await expect.element(sync).toBeDisabled();
		expect(operate).not.toHaveBeenCalled();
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

it("[goals.web] lists the project's actual verifiers and submits the selected specialist", async () => {
	const size = [innerWidth, innerHeight] as const;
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
			queue: [],
			proposals: [],
			goals: [],
			goalVerifiers: ["verifier", "test-verifier", "security-verifier", "project-check"],
		};
		const operate = vi.fn().mockResolvedValue([]);
		const props = { sid, state, mode: "ACT", status: "RUNNING", blocked: false, operate };
		const view = await render(ScrapyardOperations, props);
		await page.getByText(/目標與驗證/).click();
		const select = page.getByLabelText("驗證者");
		const add = page.getByRole("button", { name: "新增目標" });
		expect(
			[...document.querySelectorAll(".operations select option")].some(
				(o) => o.textContent === "reviewer",
			),
		).toBe(false);
		await select.selectOptions("project-check");
		await page.getByLabelText("新目標").fill("確認中斷後仍能續跑");
		await expect.element(select).toHaveValue("project-check");
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
		await add.click();
		expect(operate).toHaveBeenLastCalledWith(
			"goals/revise",
			expect.objectContaining({
				operations: [
					{ op: "add", goal: { title: "確認中斷後仍能續跑", verifierAgent: "project-check" } },
				],
				syncTasks: true,
			}),
			"POST",
		);
		await expect.element(page.getByRole("status")).toHaveTextContent("操作完成");
		await page.viewport(1080, 760);
		await view.rerender({ ...props, state: { ...state, goalVerifiers: ["verifier"] } });
		await page.getByLabelText("新目標").fill("再次確認");
		await expect.element(add).toBeDisabled();
		await select.selectOptions("verifier");
		await expect.element(add).toBeEnabled();
		await view.rerender({ ...props, status: "WAITING_APPROVAL" });
		await expect.element(page.getByText(/計畫等待核准/)).toBeVisible();
		await expect.element(add).toBeDisabled();
		expect(operate).toHaveBeenCalledTimes(1);
	} finally {
		await page.viewport(...size);
	}
});
