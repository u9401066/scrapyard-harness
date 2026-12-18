// SPDX-License-Identifier: Apache-2.0
import { crc32, inflateSync } from "node:zlib";
import { type ChatAttachment, chatAttachmentLimits } from "@scrapyard/protocol";

function dimensions(w: number, h: number) {
  const limit = chatAttachmentLimits.imageEdge;
  return w > 0 && h > 0 && w <= limit && h <= limit;
}

// Validate the static container, not just the filename or its first bytes.
// Bound decompression before touching a PNG's compressed image rows.
function png(b: Buffer) {
  if (b.length < 57 || b.toString("hex", 0, 8) !== "89504e470d0a1a0a") return false;
  const width = b.readUInt32BE(16);
  const height = b.readUInt32BE(20);
  const depth = b.readUInt8(24);
  const color = b.readUInt8(25);
  const channels = [1, 0, 3, 1, 2, 0, 4][color];
  if (
    !channels ||
    !dimensions(width, height) ||
    ![1, 2, 4, 8, 16].includes(depth) ||
    (depth < 8 && color !== 0 && color !== 3) ||
    (color === 3 && depth > 8) ||
    b[26] !== 0 ||
    b[27] !== 0 ||
    (b[28] !== 0 && b[28] !== 1)
  )
    return false;
  const data: Buffer[] = [];
  let palette = false;
  for (let offset = 8; offset + 12 <= b.length; ) {
    const length = b.readUInt32BE(offset);
    const tag = b.toString("latin1", offset + 4, offset + 8);
    const end = offset + length + 8;
    if (end + 4 > b.length || crc32(b.subarray(offset + 4, end)) !== b.readUInt32BE(end))
      return false;
    if (offset === 8) {
      if (tag !== "IHDR" || length !== 13) return false;
    } else if (tag === "IDAT") data.push(b.subarray(offset + 8, end));
    else if (tag === "PLTE") {
      if (palette || data.length || !length || length % 3 || length > 768) return false;
      palette = true;
    } else if (tag === "IEND") {
      if (length || end + 4 !== b.length || !data.length || (color === 3 && !palette)) return false;
      const passes =
        b[28] === 1
          ? ([
              [0, 0, 8, 8],
              [4, 0, 8, 8],
              [0, 4, 4, 8],
              [2, 0, 4, 4],
              [0, 2, 2, 4],
              [1, 0, 2, 2],
              [0, 1, 1, 2],
            ] as const)
          : ([[0, 0, 1, 1]] as const);
      const rows: number[] = [];
      for (const [x, y, dx, dy] of passes) {
        const columns = Math.ceil((width - x) / dx);
        if (columns <= 0) continue;
        const stride = 1 + Math.ceil((columns * channels * depth) / 8);
        for (let line = y; line < height; line += dy) rows.push(stride);
      }
      const expected = rows.reduce((sum, n) => sum + n, 0);
      if (expected > 64 * 1024 * 1024 + 8192) return false;
      const pixels = inflateSync(Buffer.concat(data), { maxOutputLength: expected });
      if (pixels.length !== expected) return false;
      let cursor = 0;
      for (const row of rows) {
        if (pixels.readUInt8(cursor) > 4) return false;
        cursor += row;
      }
      return true;
    } else if (!/^[a-z][a-zA-Z]{3}$/.test(tag) || ["acTL", "fcTL", "fdAT"].includes(tag))
      return false;
    offset = end + 4;
  }
  return false;
}

function jpeg(b: Buffer) {
  if (b.length < 24 || b.readUInt16BE(0) !== 0xffd8) return false;
  let pos = 2,
    frame = false,
    scan = false;
  while (pos < b.length) {
    if (b[pos++] !== 0xff) return false;
    while (b[pos] === 0xff) pos++;
    const tag = b[pos++];
    if (tag === 0xd9) return frame && scan && pos === b.length;
    if (tag === undefined || pos + 2 > b.length) return false;
    const size = b.readUInt16BE(pos);
    if (size < 2 || pos + size > b.length) return false;
    if ([0xc0, 0xc1, 0xc2].includes(tag)) {
      if (
        frame ||
        size < 11 ||
        b[pos + 2] !== 8 ||
        !dimensions(b.readUInt16BE(pos + 5), b.readUInt16BE(pos + 3))
      )
        return false;
      const channels = b.readUInt8(pos + 7);
      if (![1, 3, 4].includes(channels) || size !== 8 + 3 * channels) return false;
      frame = true;
    } else if (tag === 0xda) {
      if (!frame || size < 8 || size !== 6 + 2 * b.readUInt8(pos + 2)) return false;
      scan = true;
      pos += size;
      const start = pos;
      // Byte-stuffed FF and restart markers are part of the current scan.
      while (pos + 1 < b.length) {
        if (b[pos] !== 0xff) pos++;
        else if (b[pos + 1] === 0 || (b[pos + 1]! >= 0xd0 && b[pos + 1]! <= 0xd7)) pos += 2;
        else break;
      }
      if (pos === start) return false;
      continue;
    } else if (![0xc4, 0xdb, 0xdd, 0xfe].includes(tag) && (tag < 0xe0 || tag > 0xef)) return false;
    pos += size;
  }
  return false;
}

function webp(b: Buffer) {
  if (
    b.length < 26 ||
    b.toString("latin1", 0, 4) !== "RIFF" ||
    b.readUInt32LE(4) !== b.length - 8 ||
    b.toString("latin1", 8, 12) !== "WEBP"
  )
    return false;
  let canvas: [number, number] | undefined;
  let frame = false;
  for (let pos = 12; pos < b.length; ) {
    if (pos + 8 > b.length) return false;
    const tag = b.toString("latin1", pos, pos + 4);
    const size = b.readUInt32LE(pos + 4);
    const start = pos + 8;
    const end = start + size;
    if (!size || end > b.length || (size % 2 && b[end] !== 0)) return false;
    if (tag === "VP8X") {
      if (pos !== 12 || size !== 10 || (b.readUInt8(start) & 0xc3) !== 0) return false;
      canvas = [b.readUIntLE(start + 4, 3) + 1, b.readUIntLE(start + 7, 3) + 1];
      if (!dimensions(...canvas)) return false;
    } else if (tag === "VP8L" || tag === "VP8 ") {
      if (frame) return false;
      let width: number, height: number;
      if (tag === "VP8L") {
        if (size <= 5 || b[start] !== 0x2f) return false;
        const header = b.readUInt32LE(start + 1);
        if (header >>> 29) return false;
        width = (header & 0x3fff) + 1;
        height = ((header >>> 14) & 0x3fff) + 1;
      } else {
        if (
          size <= 10 ||
          b.readUInt8(start) & 1 ||
          b.toString("hex", start + 3, start + 6) !== "9d012a"
        )
          return false;
        width = b.readUInt16LE(start + 6) & 0x3fff;
        height = b.readUInt16LE(start + 8) & 0x3fff;
      }
      if (!dimensions(width, height) || (canvas && (canvas[0] !== width || canvas[1] !== height)))
        return false;
      frame = true;
    } else if (!canvas || !["ALPH", "EXIF", "XMP ", "ICCP"].includes(tag)) return false;
    pos = end + (size % 2);
  }
  return frame;
}

export function validChatImage(file: ChatAttachment) {
  const raw = Buffer.from(file.data, "base64");
  if (raw.length > chatAttachmentLimits.imageBytes || raw.toString("base64") !== file.data)
    return false;
  try {
    if (file.type === "image/png") return png(raw);
    if (file.type === "image/jpeg") return jpeg(raw);
    return file.type === "image/webp" && webp(raw);
  } catch {
    // Corrupt compressed pixels are a request error. Never log raw bytes.
    return false;
  }
}
