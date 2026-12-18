// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import WorkspaceHost from "./__tests__/WorkspaceHost.svelte";

const viewport = [innerWidth, innerHeight] as const;
const button = (name: string | RegExp) =>
	page.getByRole("button", { name, exact: typeof name === "string" });
const draft = page.getByPlaceholder("輸入訊息…");
afterEach(async () => {
	vi.unstubAllGlobals();
	await page.viewport(...viewport);
});
function setup() {
	const parent = crypto.randomUUID(),
		messageId = crypto.randomUUID();
	const messages = [
		{ seq: 3, payload: { role: "user", content: "這段程式安全嗎？", messageId } },
		{ seq: 9, payload: { role: "assistant", content: "請檢查輸入型別。", messageId } },
	];
	const initial = { id: parent, title: "輸入驗證", repoId: "", updatedAt: Date.now() };
	const sessions: (typeof initial & { branchFrom?: { sessionId: string; sourceSeq: number } })[] = [
		initial,
	];
	const requests: Record<string, unknown>[] = [];
	const sends: Record<string, unknown>[] = [];
	let retry = true;
	vi.stubGlobal(
		"EventSource",
		class {
			close() {}
		},
	);
	vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
		const path = url.replace("/workspaces/api/", "");
		if (path === "models") return Response.json({ data: [] });
		if (path === "sessions?approvals=counts") return Response.json(sessions);
		if (path.includes("/messages")) {
			if (path !== "sessions/" + parent + "/messages")
				await new Promise<void>((done) => requestAnimationFrame(() => done()));
			return Response.json({
				messages: path === "sessions/" + parent + "/messages" ? messages : [],
				more: false,
			});
		}
		const payload = JSON.parse(String(options?.body));
		if (path === "sessions/" + parent + "/branch") {
			requests.push(payload);
			if (retry) {
				retry = false;
				return Response.json({ error: "internal-only" }, { status: 503 });
			}
			const { action, sourceSeq } = payload;
			const sessionId = crypto.randomUUID();
			sessions.unshift({
				...initial,
				id: sessionId,
				title: "新分支",
				branchFrom: { sessionId: parent, sourceSeq },
			});
			return Response.json({
				action,
				sourceSeq,
				sourceSessionId: parent,
				sessionId,
				draft: action === "branch" ? "" : messages[0].payload.content,
			});
		}
		if (path.endsWith("/chat")) {
			sends.push({ path, ...payload });
			return Response.json({});
		}
		throw Error(path);
	});
	render(WorkspaceHost);
	return { requests, sends, sessions };
}
it("[branches.web] preserves the parent draft, cancels safely and retries the same branch without submitting edited text", async () => {
	await page.viewport(1200, 800);
	const { requests, sends } = setup();
	await draft.fill("原本的草稿");
	await button("編輯訊息").click();
	await button("取消").click();
	expect(requests).toHaveLength(0);
	await button("編輯訊息").click();
	await button("帶到新草稿").click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("無法確認分支");
	await button("重試建立分支").click();
	await expect.element(draft).toHaveValue("這段程式安全嗎？");
	expect(requests[0]).toMatchObject({ sourceSeq: 3, action: "edit" });
	expect(requests[1]).toEqual(requests[0]);
	await button(/返回原對話/).click();
	await expect.element(draft).toHaveValue("原本的草稿");
	expect(sends).toEqual([]);
});
it("[branches.regenerate] asks only in the new conversation after confirmation and copies history without sending on mobile", async () => {
	await page.viewport(375, 770);
	const { requests, sends, sessions } = setup();
	await button("重新生成").click();
	expect(sends).toHaveLength(0);
	await button("重新生成回答").click();
	await button("重試建立分支").click();
	await expect.element(button(/返回原對話/)).toBeVisible();
	expect(requests[1]).toMatchObject({ action: "regenerate", sourceSeq: 9 });
	// The destination renders before its initial message load and send finish.
	await vi.waitFor(() => expect(sends).toHaveLength(1));
	expect(sends).toMatchObject([
		{ path: "sessions/" + sessions[0].id + "/chat", chatOnly: true, content: "這段程式安全嗎？" },
	]);
	await button(/返回原對話/).click();
	await button("從這裡分支").last().click();
	await button("建立分支").click();
	await expect.element(button(/返回原對話/)).toBeVisible();
	expect(requests[2]).toMatchObject({ action: "branch", sourceSeq: 9 });
	expect(sends).toHaveLength(1);
});
