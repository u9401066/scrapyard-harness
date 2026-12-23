// Plain text stays text. Code fences are parsed without evaluating Markdown or HTML.
import { nextCodeFence } from "@scrapyard/client/presentation";

export type MessagePart =
  { kind: "text"; text: string } | { kind: "code"; language: string; text: string };

export function splitMessage(content: string): MessagePart[] {
  const parts: MessagePart[] = [];
  let start = 0;
  while (true) {
    const fence = nextCodeFence(content, start);
    if (!fence) break;
    if (fence.start > start) parts.push({ kind: "text", text: content.slice(start, fence.start) });
    parts.push({ kind: "code", language: fence.language || "程式碼", text: fence.text });
    start = fence.end;
  }
  if (start < content.length) parts.push({ kind: "text", text: content.slice(start) });
  return parts;
}
