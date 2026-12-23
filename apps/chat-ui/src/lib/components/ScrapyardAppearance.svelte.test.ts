// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import { setMessageSize } from "../stores/messageSize";
import { setTheme, switchTheme } from "../switchTheme";
import AppearanceHost from "./__tests__/AppearanceHost.svelte";

const radio = (name: string) => page.getByRole("radio", { name, exact: true });
const original = { width: innerWidth, height: innerHeight };
const themeKey = "theme";
const sizeKey = "scrapyard:message-size";

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	setTheme("light");
	setMessageSize("regular");
	localStorage.removeItem(themeKey);
	localStorage.removeItem(sizeKey);
	await page.viewport(original.width, original.height);
});

it("[settings.appearance] follows the OS, syncs the sidebar theme toggle and restores both sides of a conversation", async () => {
	await page.viewport(1024, 820);
	const dark = () => document.documentElement.classList.contains("dark");
	const query = window.matchMedia.bind(window);
	const events = new Set<EventTarget>();
	let prefersDark = false;
	vi.stubGlobal("matchMedia", (media: string) => {
		if (media !== "(prefers-color-scheme: dark)") return query(media);
		// Browsers return a fresh query object for each matchMedia call.
		const result = Object.defineProperty(new EventTarget(), "matches", { get: () => prefersDark });
		events.add(result);
		return result;
	});
	const update = (value: boolean) => {
		prefersDark = value;
		for (const item of events) item.dispatchEvent(new Event("change"));
	};
	localStorage.setItem(themeKey, "light");
	localStorage.setItem(sizeKey, "large");
	const host = await render(AppearanceHost);
	const user = page.getByText("顯示程式碼", { exact: true });
	const reply = page.getByText("這是範例", { exact: true });
	const code = page.getByText("const n = 42;", { exact: true });
	await expect.element(radio("淺色")).toBeChecked();
	await expect.element(radio("大")).toBeChecked();
	await expect.element(user).toHaveStyle({ fontSize: "18px" });
	await expect.element(reply).toHaveStyle({ fontSize: "18px" });
	await expect.element(code).toBeVisible();
	const codeSize = parseFloat(getComputedStyle(code.element()).fontSize);
	await radio("跟隨系統").click();
	expect(localStorage.getItem(themeKey)).toBe("system");
	update(true);
	expect(dark()).toBe(true);
	await radio("淺色").click();
	update(false);
	update(true);
	expect(dark()).toBe(false);
	switchTheme();
	await expect.element(radio("深色")).toBeChecked();
	await radio("小").click();
	await expect.element(user).toHaveStyle({ fontSize: "14px" });
	await expect.element(reply).toHaveStyle({ fontSize: "14px" });
	expect(parseFloat(getComputedStyle(code.element()).fontSize)).toBeLessThan(codeSize);
	// A theme change must preserve the newline preceding the closing fence.
	expect(code.element().textContent).toBe("const n = 42;\n");
	expect(localStorage.getItem(sizeKey)).toBe("compact");
	expect(localStorage.getItem(themeKey)).toBe("dark");
	await host.unmount();
	await page.viewport(360, 740);
	const mobile = await render(AppearanceHost);
	await expect.element(radio("深色")).toBeChecked();
	await expect.element(radio("小")).toBeChecked();
	await expect.element(user).toHaveStyle({ fontSize: "14px" });
	await radio("跟隨系統").click();
	update(false);
	expect(dark()).toBe(false);
	await radio("大").click();
	await expect.element(reply).toHaveStyle({ fontSize: "18px" });
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
		throw new Error("Blocked");
	});
	await radio("標準").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("僅在本頁生效");
	await radio("深色").click();
	expect(dark()).toBe(true);
	await mobile.unmount();
	vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
		throw new Error("Blocked");
	});
	await render(AppearanceHost);
	await expect.element(radio("深色")).toBeChecked();
	await expect.element(radio("標準")).toBeChecked();
	await expect.element(page.getByRole("alert")).toHaveTextContent("僅在本頁生效");
});
