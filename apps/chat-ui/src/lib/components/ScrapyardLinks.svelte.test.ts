// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import { page as state } from "./__tests__/appMocks";
import Links from "./ScrapyardLinks.svelte";

const desktop = [innerWidth, innerHeight] as const;
afterEach(async () => {
	vi.restoreAllMocks();
	await page.viewport(...desktop);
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
	await page.getByRole("button", { name: "複製連線網址" }).click();
	expect(copy).toHaveBeenCalledWith(url);
	await expect.element(page.getByText("已複製網址")).toBeVisible();
	expect(document.body.scrollWidth).toBeLessThanOrEqual(360);
});
