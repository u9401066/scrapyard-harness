// SPDX-License-Identifier: Apache-2.0

import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-svelte";
import type { ChatAttachment } from "#lib/types/ChatAttachment";
import { AttachmentRejection, readChatAttachments } from "#lib/utils/readChatAttachments";
import Host from "./__tests__/AttachmentsHost.svelte";

const view = [innerWidth, innerHeight] as const;
afterEach(async () => {
	await page.viewport(...view);
	vi.restoreAllMocks();
});

const button = (name: string) => page.getByRole("button", { name, exact: true });
const draft = page.getByPlaceholder("輸入訊息…");
const note = (name: string, data = "繁體中文\n<code>安全預覽</code>") =>
	new File([data], name, { type: "text/plain" });
function imageFixture(format = "png", width = 2) {
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = 2;
	const type = `image/${format}`;
	const data = canvas.toDataURL(type).split(",")[1];
	const file = new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], `圖.${format}`, {
		type,
	});
	return { data, file };
}
function transfer(file?: File) {
	const data = new DataTransfer();
	if (file) data.items.add(file);
	else data.setData("text/plain", "一般文字");
	return data;
}
function paste(file?: File) {
	return draft.element().dispatchEvent(
		new ClipboardEvent("paste", {
			bubbles: true,
			cancelable: true,
			clipboardData: transfer(file),
		}),
	);
}

it("[attachments.pick] selects, previews and removes UTF-8 and image files with atomic size and content checks", async () => {
	const change = vi.fn<(files: ChatAttachment[]) => void>();
	await render(Host, { onchange: change });
	await expect.element(button("加入附件")).toBeEnabled();
	const picker = page.getByLabelText("選擇附件");
	const image = imageFixture();
	const text = note("範例.md");
	await userEvent.upload(picker, [text, image.file]);
	const textButton = button("預覽 範例.md");
	await expect.element(textButton).toBeVisible();
	expect(change).toHaveBeenLastCalledWith([
		{ name: text.name, type: "text/plain", data: await text.text() },
		{ name: image.file.name, type: "image/png", data: image.data },
	]);
	await textButton.click();
	const preview = page.getByRole("dialog");
	await expect.element(preview).toHaveTextContent("繁體中文 <code>安全預覽</code>");
	expect(preview.element().querySelector("code")).toBeNull();
	await userEvent.keyboard("{Escape}");
	await expect.element(textButton).toHaveFocus();
	await button("預覽 圖.png").click();
	const picture = page.getByRole("img", { name: "圖.png" });
	await expect.element(picture).toHaveAttribute("src", `data:image/png;base64,${image.data}`);
	await button("關閉附件預覽").click();
	await button("移除 圖.png").click();
	await expect.element(button("預覽 圖.png")).not.toBeInTheDocument();
	await userEvent.upload(picker, [note("ok.txt"), note(".env.local")]);
	await expect.element(page.getByRole("alert")).toBeVisible();
	await expect.element(button("預覽 ok.txt")).not.toBeInTheDocument();
	await expect.element(textButton).toBeVisible();
	expect(change).toHaveBeenCalledTimes(2);
	await button("移除 範例.md").click();
	expect(change).toHaveBeenLastCalledWith([]);
	await userEvent.upload(picker, text);
	await expect.element(textButton).toBeVisible();
	for (const format of ["jpeg", "webp"]) {
		const { file, data } = imageFixture(format);
		expect(await readChatAttachments([], [file], true)).toEqual([
			{ name: file.name, type: file.type, data },
		]);
	}

	for (const rejected of [
		note("../a.txt"),
		note("C:\\a.txt"),
		note("sample.txt", "-----BEGIN PRIVATE KEY-----"),
		note("n.txt", "a\u0000b"),
		note("too-long.txt", "x".repeat(12001)),
		new File([Uint8Array.of(195, 40)], "invalid.txt", { type: "text/plain" }),
		new File(["broken"], "invalid.png", { type: "image/png" }),
		new File([image.file.slice(0, 12)], "truncated.png", { type: "image/png" }),
		imageFixture("png", 4097).file,
		new File([new Uint8Array(48 * 1024 + 1)], "large.txt", { type: "text/plain" }),
		new File([new Uint8Array(256 * 1024 + 1)], "large.jpg", { type: "image/jpeg" }),
	])
		await expect(readChatAttachments([], [rejected], true)).rejects.toBeInstanceOf(
			AttachmentRejection,
		);
	await expect(readChatAttachments([], Array(5).fill(text), true)).rejects.toBeInstanceOf(
		AttachmentRejection,
	);
	await expect(
		readChatAttachments(
			[],
			[note("one.txt", "x".repeat(8000)), note("two.txt", "x".repeat(4001))],
			true,
		),
	).rejects.toBeInstanceOf(AttachmentRejection);
});

it("[attachments.paste] keeps the native textarea, focus and draft through paste and drop, rejects unsupported images and abandons stale reads", async () => {
	await page.viewport(360, 740);
	const onchange = vi.fn();
	const host = await render(Host, { onchange, images: false });
	await draft.fill("保留這句話");
	const element = draft.element() as HTMLTextAreaElement;
	element.setSelectionRange(1, 3);
	expect(paste()).toBe(true);
	expect(paste(imageFixture().file)).toBe(false);
	await expect.element(page.getByRole("alert")).toHaveTextContent("目前模型不支援圖片");
	expect(onchange).not.toHaveBeenCalled();
	expect(paste(note("第一份.txt"))).toBe(false);
	await expect.element(button("預覽 第一份.txt")).toBeVisible();
	const drag = (event: string, dataTransfer: DataTransfer) =>
		element.dispatchEvent(new DragEvent(event, { bubbles: true, cancelable: true, dataTransfer }));
	expect(drag("drop", transfer())).toBe(true);
	const data = transfer(note(`${"很長的第二份附件檔名".repeat(6)}.md`));
	drag("dragenter", data);
	expect(drag("dragover", data)).toBe(false);
	await expect.element(draft).toHaveFocus();
	expect(drag("drop", data)).toBe(false);
	await expect
		.element(page.getByRole("list", { name: "訊息附件" }).getByRole("listitem"))
		.toHaveLength(2);
	expect(onchange).toHaveBeenCalledTimes(2);
	expect(draft.element()).toBe(element);
	expect([element.selectionStart, element.selectionEnd]).toEqual([1, 3]);
	await expect.element(draft).toHaveFocus();
	await expect.element(draft).toHaveValue("保留這句話");
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
	const slow = note("延遲.txt");
	const read = Promise.withResolvers<ArrayBuffer>();
	vi.spyOn(slow, "arrayBuffer").mockReturnValue(read.promise);
	expect(paste(slow)).toBe(false);
	await expect.element(page.getByText("正在讀取附件…")).toBeVisible();
	await host.rerender({ sid: "two" });
	read.resolve(await slow.slice().arrayBuffer());
	await new Promise((resolve) => requestAnimationFrame(resolve));
	expect(onchange).toHaveBeenCalledTimes(2);
});
