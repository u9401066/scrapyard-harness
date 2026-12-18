// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import WorkspaceHost from "./__tests__/WorkspaceHost.svelte";

afterEach(() => vi.unstubAllGlobals());

it("[chat.ime] lets Chinese candidate selection and multiline paste finish before sending once", async () => {
	const sent: string[] = [];
	vi.stubGlobal(
		"EventSource",
		class {
			close() {}
		},
	);
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, options?: RequestInit) => {
		const path = String(input).replace("/workspaces/api/", "");
		if (path === "models") return Response.json({ data: [] });
		if (path === "sessions?approvals=counts")
			return Response.json([{ id: "ime", title: "輸入法", repoId: "", updatedAt: Date.now() }]);
		if (path === "sessions/ime/messages") return Response.json({ messages: [], more: false });
		if (path === "sessions/ime/chat") {
			sent.push(JSON.parse(String(options?.body)).content);
			return Response.json({});
		}
		throw new Error(`Unexpected request ${path}`);
	});
	render(WorkspaceHost);
	const draft = page.getByPlaceholder("輸入訊息…");
	await draft.fill("貼上第一行\n第二行");
	(draft.element() as HTMLTextAreaElement).select();
	await userEvent.copy();
	await draft.fill("選字");
	await expect.element(page.getByRole("button", { name: "送出", exact: true })).toBeEnabled();
	const input = draft.element();
	const enter = (init: KeyboardEventInit = {}) =>
		input.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "Enter",
				bubbles: true,
				cancelable: true,
				...init,
			}),
		);
	input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
	expect(enter()).toBe(true);
	input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
	// Browsers can deliver the confirming key separately from composition events.
	expect(enter({ isComposing: true })).toBe(true);
	expect(enter({ keyCode: 229 })).toBe(true);
	await expect.element(draft).toHaveValue("選字");
	await expect.element(draft).toHaveFocus();
	await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
	await userEvent.paste();
	await expect.element(draft).toHaveValue("選字\n貼上第一行\n第二行");
	expect(sent).toEqual([]);
	await userEvent.keyboard("{Enter}");
	await expect.element(draft).toHaveValue("");
	expect(sent).toEqual(["選字\n貼上第一行\n第二行"]);
});
