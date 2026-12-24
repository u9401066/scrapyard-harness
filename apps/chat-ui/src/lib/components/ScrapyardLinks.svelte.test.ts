// SPDX-License-Identifier: Apache-2.0
import type { IdeNode, IdePresence } from "@scrapyard/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import { page as state } from "./__tests__/appMocks";
import Ide from "./ScrapyardIde.svelte";
import Links from "./ScrapyardLinks.svelte";

const desktop = [innerWidth, innerHeight] as const;
afterEach(async () => {
	vi.restoreAllMocks();
	await page.viewport(...desktop);
});

it("[nodes.web] inspects capabilities and dispatches validated aggregate checks without retargeting", async () => {
	await page.viewport(320, 568);
	state.data = { publicIdeUrl: "wss://edge.example/v1/ws" };
	const session = crypto.randomUUID();
	const local: IdeNode = {
		key: crypto.randomUUID(),
		location: "local",
		tools: ["diagnostics", "navigation", "refactor", "patch"],
		languages: ["typescript", "svelte"],
		active: null,
		latencyMs: 34,
		last: { tool: "navigation", outcome: "succeeded", ms: 21 },
	};
	const remote: IdeNode = {
		...local,
		key: crypto.randomUUID(),
		location: "remote",
		languages: ["python"],
		latencyMs: null,
		last: { tool: "diagnostics", outcome: "failed", ms: 440 },
	};
	const ide: IdePresence = {
		viewers: 2,
		remoteViewers: 1,
		node: "local",
		pool: [local, remote],
	};
	const numbers = { key: remote.key, files: 8, errors: 2, warnings: 3, ms: 116 };
	const api = vi.fn().mockResolvedValue(numbers);
	const host = await render(Ide, { session, ide, api });
	const toggle = page.getByRole("button", { name: "IDE 節點與診斷" });
	const list = page.getByRole("list", { name: "工作樹節點" });
	const summary = page.getByRole("region", { name: "IDE 節點與診斷" }).getByRole("status");
	const check = page.getByRole("button", { name: "執行診斷" });
	const target = page.getByLabelText("診斷節點");
	const language = page.getByLabelText("語言");
	await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
	await toggle.click();
	await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
	await expect.element(list).toHaveTextContent("上次診斷 · 失敗 · 440 ms");
	await expect.element(list).toHaveTextContent("34 ms");
	await expect.element(list).toHaveTextContent(local.key.slice(0, 6));
	expect(list.element().textContent).not.toContain(local.key);
	await language.selectOptions("python");
	await target.selectOptions(local.key);
	await expect.element(check).toBeDisabled();
	await target.selectOptions(remote.key);
	await host.rerender({ ide: { ...ide, pool: [local, { ...remote, active: "command" }] } });
	await expect.element(check).toBeDisabled();
	await expect.element(page.getByText(/忙碌中/)).toBeVisible();
	await host.rerender({
		ide: {
			...ide,
			pool: [local, { ...remote, last: { tool: "diagnostics", outcome: "unknown", ms: 1000 } }],
		},
	});
	await expect.element(check).toBeDisabled();
	await expect.element(page.getByText(/請先檢查工作樹/)).toBeVisible();
	await host.rerender({ ide: { ...ide, pool: [local, { ...remote, tools: ["patch"] }] } });
	await expect.element(check).toBeDisabled();
	await expect.element(page.getByText(/不支援「診斷」/)).toBeVisible();
	expect(api).not.toHaveBeenCalled();
	await host.rerender({ ide });
	await check.click();
	const route = "sessions/" + session + "/node/check";
	expect(api).toHaveBeenLastCalledWith(route, { target: remote.key, language: "python" });
	await expect.element(summary).toHaveTextContent("8 個檔案 · 2 個錯誤 · 3 個警告");
	expect(document.body.scrollWidth).toBeLessThanOrEqual(320);
	await page.viewport(1280, 800);
	await toggle.click();
	await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
	await expect.element(list).not.toBeInTheDocument();
	await toggle.click();
	const delayed = Promise.withResolvers<unknown>();
	api.mockReturnValueOnce(delayed.promise);
	await check.click();
	await expect.element(page.getByRole("button", { name: "診斷中…" })).toBeDisabled();
	await host.rerender({ offline: true });
	await expect.element(list).not.toBeInTheDocument();
	await expect.element(check).toBeDisabled();
	await host.rerender({ offline: false, ide });
	delayed.resolve(numbers);
	await expect.element(summary).not.toBeInTheDocument();
	await expect.element(check).toBeDisabled();
	await expect.element(page.getByText(/指定節點已離線/)).toBeVisible();
	await target.selectOptions("");
	await language.selectOptions("");
	api.mockResolvedValueOnce({ ...numbers, path: "not-for-browser" });
	await check.click();
	expect(api).toHaveBeenLastCalledWith(route, {});
	await expect.element(page.getByRole("alert")).toBeVisible();
	expect(document.body.innerText).not.toContain("not-for-browser");
	expect(api).toHaveBeenCalledTimes(3);
});
it("[connect.web] exposes a versioned VSIX and the repository before pairing, and copies only the configured endpoint", async () => {
	await page.viewport(360, 740);
	const url = "wss://edge.example:3080/v1/ws";
	state.data = { publicIdeUrl: url };
	const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
	render(Links);
	const download = page.getByRole("link", { name: /下載 VS Code/ });
	const source = page.getByRole("link", { name: "GitHub" });
	await expect.element(download).toBeVisible();
	expect(download.element().getAttribute("href")).toMatch(
		/^(?:https:\/\/github\.com\/u9401066\/scrapyard-harness\/releases\/download\/v\d+\.\d+\.\d+|\/downloads)\/scrapyard-vscode-client-\d+\.\d+\.\d+\.vsix$/,
	);
	await expect
		.element(source)
		.toHaveAttribute("href", "https://github.com/u9401066/scrapyard-harness");
	await expect.element(source).toHaveAttribute("rel", "noopener noreferrer");
	for (const [label, scheme] of [
		["用 VS Code 連線", "vscode"],
		["用 Insiders 連線", "vscode-insiders"],
	] as const) {
		await expect
			.element(page.getByRole("link", { name: label }))
			.toHaveAttribute(
				"href",
				scheme + "://scrapyard.scrapyard-vscode-client/connect?server=" + encodeURIComponent(url),
			);
	}
	await page.getByText("安裝與連線").click();
	const build = {
		VITE_SCRAPYARD_WEB: import.meta.env.VITE_SCRAPYARD_WEB,
		VITE_SCRAPYARD_RELEASE: import.meta.env.VITE_SCRAPYARD_RELEASE,
		VITE_SCRAPYARD_CLIENT: import.meta.env.VITE_SCRAPYARD_CLIENT,
		VITE_SCRAPYARD_EXTENSION: import.meta.env.VITE_SCRAPYARD_EXTENSION,
	};
	const label = [
		"此版搭配",
		"Web " + build.VITE_SCRAPYARD_WEB,
		"Harness " + build.VITE_SCRAPYARD_RELEASE,
		"Client " + build.VITE_SCRAPYARD_CLIENT,
		"VSIX " + build.VITE_SCRAPYARD_EXTENSION,
	].join(" · ");
	expect(label).not.toMatch(/undefined/);
	expect(build.VITE_SCRAPYARD_CLIENT).toBe(build.VITE_SCRAPYARD_RELEASE);
	await expect.element(page.getByText(label, { exact: true })).toBeVisible();
	expect(download.element().getAttribute("download")).toBe(
		"scrapyard-vscode-client-" + build.VITE_SCRAPYARD_EXTENSION + ".vsix",
	);
	await page.getByRole("button", { name: "複製連線網址" }).click();
	expect(copy).toHaveBeenCalledWith(url);
	await expect.element(page.getByText("已複製網址")).toBeVisible();
	expect(document.body.scrollWidth).toBeLessThanOrEqual(360);
});

it("[handoff.web] opens only the active paired conversation in VS Code or Insiders", async () => {
	await page.viewport(320, 568);
	const endpoint = "wss://edge.example:3080/v1/ws";
	const first = crypto.randomUUID();
	const next = crypto.randomUUID();
	state.data = { publicIdeUrl: endpoint };
	state.url = new URL("https://example.org/workspaces/pair?session=" + next);
	const destination = page.getByRole("link", { name: "在 VS Code 接續" });
	const alternate = page.getByRole("link", { name: "在 Insiders 接續" });
	const pairing = await render(Links);
	await expect.element(destination).not.toBeInTheDocument();
	await expect.element(alternate).not.toBeInTheDocument();
	await pairing.unmount();

	const host = await render(Ide, { session: first });
	for (const session of [first, next]) {
		await host.rerender({ session });
		const target =
			"://scrapyard.scrapyard-vscode-client/conversation?server=" +
			encodeURIComponent(endpoint) +
			"&session=" +
			session;
		await expect.element(destination).toBeVisible();
		await expect.element(destination).toHaveAttribute("href", "vscode" + target);
		await expect.element(alternate).toHaveAttribute("href", "vscode-insiders" + target);
		expect(document.body.scrollWidth).toBeLessThanOrEqual(320);
	}
	for (const session of ["", first + "&server=other"]) {
		await host.rerender({ session });
		await expect.element(destination).not.toBeInTheDocument();
		await expect.element(alternate).not.toBeInTheDocument();
	}
	await host.unmount();
	for (const publicIdeUrl of [null, "ws://edge.example/v1/ws", endpoint + "?token=bad"]) {
		state.data = { publicIdeUrl };
		const invalid = await render(Ide, { session: first });
		await expect.element(destination).not.toBeInTheDocument();
		await expect.element(alternate).not.toBeInTheDocument();
		await invalid.unmount();
	}
});
