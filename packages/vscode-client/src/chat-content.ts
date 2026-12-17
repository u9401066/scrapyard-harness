// Plain text stays text. Code fences are parsed without evaluating Markdown or HTML.
export type MessagePart =
  { kind: "text"; text: string } | { kind: "code"; language: string; text: string };

export function splitMessage(content: string): MessagePart[] {
  const parts: MessagePart[] = [];
  const opening = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?\n/gm;
  let start = 0;
  while (true) {
    const match = opening.exec(content);
    if (!match) break;
    const fence = match[1] ?? "";
    const info = (match[2] ?? "").trim();
    if (fence[0] === "`" && info.includes("`")) continue;
    if (match.index > start) parts.push({ kind: "text", text: content.slice(start, match.index) });
    const closing = new RegExp("^ {0,3}" + fence[0] + "{" + fence.length + ",}[ \\t]*\\r?$", "gm");
    closing.lastIndex = opening.lastIndex;
    const end = closing.exec(content);
    const snippet = content.slice(opening.lastIndex, end?.index);
    parts.push({ kind: "code", language: info.split(/\s+/)[0] || "程式碼", text: snippet });
    start = end ? closing.lastIndex : content.length;
    opening.lastIndex = start;
  }
  if (start < content.length) parts.push({ kind: "text", text: content.slice(start) });
  return parts;
}
