// SPDX-License-Identifier: Apache-2.0
import {
	type ChatAttachment,
	chatAttachmentSize,
	chatAttachmentSummarySchema,
	chatAttachmentsSchema,
	chatAttachmentLimits as limits,
} from "@scrapyard/protocol";
import file2base64 from "./file2base64";

export const textAccept =
	"text/*,application/json,application/xml,application/csv,.md,.ts,.tsx,.js,.jsx,.py,.go,.rs,.jsonl,.log,.yaml,.yml,.toml,.diff,.patch";
export const imageAccept = "image/png,image/jpeg,image/webp";
export class AttachmentRejection extends Error {}

function imageType(file: File) {
	const extension = file.name.split(".").pop()?.toLowerCase();
	const expected =
		extension === "jpg" || extension === "jpeg"
			? "image/jpeg"
			: extension === "png"
				? "image/png"
				: extension === "webp"
					? "image/webp"
					: undefined;
	if (!expected && !file.type.startsWith("image/")) return;
	if (
		!expected ||
		(file.type && file.type !== expected && file.type !== "application/octet-stream")
	)
		throw new AttachmentRejection("只接受 PNG、JPEG、WebP 圖片，格式必須與副檔名相符。");
	return expected;
}

async function readImage(file: File, type: ChatAttachment["type"]) {
	const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
	const matches =
		type === "image/png"
			? [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => head[i] === n)
			: type === "image/jpeg"
				? head[0] === 255 && head[1] === 216 && head[2] === 255
				: String.fromCharCode(...head.slice(0, 4), ...head.slice(8, 12)) === "RIFFWEBP";
	if (!matches) throw new AttachmentRejection("圖片內容與格式不符。");
	let image: ImageBitmap;
	try {
		image = await createImageBitmap(file);
	} catch {
		throw new AttachmentRejection("無法解碼圖片，請檢查檔案是否損毀。");
	}
	const edge = Math.max(image.width, image.height);
	image.close();
	if (edge > limits.imageEdge) throw new AttachmentRejection("圖片寬高不可超過 4,096 像素。");
	return file2base64(file);
}

async function readText(file: File) {
	const bytes = await file.arrayBuffer();
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		throw new AttachmentRejection("文字附件必須是有效的 UTF-8 編碼。");
	}
}

/** Validate the whole selection before updating the draft. Never return a partial batch. */
export async function readChatAttachments(
	existing: ChatAttachment[],
	selected: File[],
	images: boolean,
) {
	if (existing.length + selected.length > limits.files)
		throw new AttachmentRejection("每則訊息最多可加入 4 個附件。");
	const text = existing.filter((f) => f.type === "text/plain");
	let characters = text.reduce((n, f) => n + f.data.length, 0);
	let textBytes = text.reduce((n, f) => n + chatAttachmentSize(f), 0);
	let total = existing
		.filter((f) => f.type !== "text/plain")
		.reduce((n, f) => n + chatAttachmentSize(f), 0);
	const next = [...existing];
	for (const file of selected) {
		if (!chatAttachmentSummarySchema.shape.name.safeParse(file.name).success)
			throw new AttachmentRejection("請使用不含路徑及敏感資訊的檔名（最多 120 字元）。");
		const type = imageType(file);
		if (type && !images)
			throw new AttachmentRejection(
				"目前模型不支援圖片，或這是專案對話。請在已開放圖片的一般對話使用。",
			);
		if (type && file.size > limits.imageBytes)
			throw new AttachmentRejection("每張圖片最多 256 KiB。");
		if (!type) textBytes += file.size;
		if (textBytes > limits.textBytes) throw new AttachmentRejection("文字附件合計最多 48 KiB。");
		if (type) total += file.size;
		if (total > limits.totalImageBytes) throw new AttachmentRejection("圖片附件合計最多 512 KiB。");
		const data = type ? await readImage(file, type) : await readText(file);
		if (!type) characters += data.length;
		if (characters > limits.textLength)
			throw new AttachmentRejection("文字附件合計最多 12,000 個字元。");
		next.push({ name: file.name, type: type ?? "text/plain", data });
	}
	if (!chatAttachmentsSchema.safeParse(next).success)
		throw new AttachmentRejection("附件未通過檢查。請移除敏感資料、私鑰、空白或二進位檔案。");
	return next;
}
