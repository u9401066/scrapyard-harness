// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

export const chatAttachmentLimits = {
  files: 4,
  nameLength: 120,
  textLength: 12_000,
  textBytes: 48 * 1024,
  imageBytes: 256 * 1024,
  totalImageBytes: 512 * 1024,
  imageEdge: 4096,
} as const;

const mime = z.enum(["text/plain", "image/png", "image/jpeg", "image/webp"]);
const limits = chatAttachmentLimits;
const sensitiveName =
  /(?:^|[._-])(?:env|git(?:config|credentials)?|credentials?|secrets?|tokens?|passwords?|passwd|shadow|auth|netrc|npmrc|pypirc|kubeconfig|private[-_]?key|api[-_]?key|id[-_](?:rsa|dsa|ecdsa|ed25519)|pem|p12|pfx|key|der|jks|kdbx|gpg)(?:[._-]|$)/i;
function safeName(value: string) {
  const name = value.normalize("NFKC");
  return (
    name === name.trim() &&
    !/^[.~]|\.$|\.\.|[<>:"/\\|?*\p{C}\p{Zl}\p{Zp}]/u.test(name) &&
    !sensitiveName.test(name)
  );
}
const name = z
  .string()
  .min(1)
  .max(limits.nameLength)
  .refine(safeName, "請使用不含路徑及敏感資訊的檔名。");
export const chatAttachmentSummarySchema = z.strictObject({
  name,
  type: mime,
  size: z.number().int().positive().max(limits.imageBytes),
});
export type ChatAttachmentSummary = z.infer<typeof chatAttachmentSummarySchema>;

const privateText =
  /-----BEGIN[ \t]+(?:[A-Z0-9_-]+[ \t]+)*PRIVATE[ \t]+KEY-----|PuTTY-User-Key-File-|(?:^|\n)\s*(?:[\w-]*(?:API_KEY|ACCESS_KEY|ACCESS_TOKEN|SECRET_KEY|PASSWORD))\s*=\s*\S+/i;
function validText(text: string) {
  // Permit ordinary line breaks and tabs, reject binary controls, lone
  // surrogates and replacement characters from a lossy UTF-8 conversion.
  return (
    text.length <= limits.textLength &&
    !!text.trim() &&
    !/[\p{Cc}\p{Cs}\uFFFD]/u.test(text.replace(/[\n\r\t]/g, "")) &&
    !privateText.test(text)
  );
}

function base64Image(data: string): number | undefined {
  if (!data || data.length > 4 * Math.ceil(limits.imageBytes / 3) || data.length % 4) return;
  try {
    const bytes = atob(data);
    if (bytes.length <= limits.imageBytes && btoa(bytes) === data) return bytes.length;
  } catch {
    return;
  }
}
const textDisallowed =
  /\.(?:png|jpe?g|webp|gif|bmp|avif|heic|svg|tiff?|pdf|exe|bin|dll|wasm|zip|tar|gz|docx?|xlsx?|pptx?|mp[34]|wav|mov|sqlite3?|db)$/i;
const imageSuffix = { "image/png": /\.png$/i, "image/jpeg": /\.jpe?g$/i, "image/webp": /\.webp$/i };
export const chatAttachmentSchema = z
  .strictObject({
    name,
    type: mime,
    data: z
      .string()
      .min(1)
      .max(4 * Math.ceil(limits.imageBytes / 3)),
  })
  .refine((file) => {
    if (file.type === "text/plain")
      return !textDisallowed.test(file.name.normalize("NFKC")) && validText(file.data);
    return imageSuffix[file.type].test(file.name) && base64Image(file.data) !== undefined;
  }, "附件的檔名、格式、內容或大小不符合限制。");
export type ChatAttachment = z.infer<typeof chatAttachmentSchema>;

export function chatAttachmentSize(file: ChatAttachment) {
  return file.type === "text/plain"
    ? new TextEncoder().encode(file.data).byteLength
    : (file.data.length / 4) * 3 - (file.data.endsWith("==") ? 2 : file.data.endsWith("=") ? 1 : 0);
}
export const chatAttachmentsSchema = z
  .array(chatAttachmentSchema)
  .min(1)
  .max(limits.files)
  .refine((files) => {
    let textLength = 0,
      textBytes = 0,
      imageBytes = 0;
    for (const file of files) {
      if (file.type === "text/plain") {
        textLength += file.data.length;
        textBytes += chatAttachmentSize(file);
      } else imageBytes += chatAttachmentSize(file);
    }
    return (
      textLength <= limits.textLength &&
      textBytes <= limits.textBytes &&
      imageBytes <= limits.totalImageBytes
    );
  }, "附件合計超過文字或圖片容量上限。");
