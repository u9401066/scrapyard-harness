// SPDX-License-Identifier: Apache-2.0

export function codeCaption(language: string, text: string): string {
  // A line break terminates the current line. An empty block has no lines.
  let count = text && !/[\r\n]$/.test(text) ? 1 : 0;
  const breaks = /\r\n?|\n/g;
  while (breaks.test(text)) count++;
  return (language || "程式碼") + " · " + count + " 行";
}

// A DOM text node can paint a literal CR as whitespace. Use LF for layout,
// retaining the original source separately for the clipboard.
export function displayLines(text: string) {
  return text.replace(/\r\n?/g, "\n");
}

// Scan the source, never a newline-normalized copy. Keep the complete line break
// before the closing delimiter in the body and the one after it in prose.
export function nextCodeFence(source: string, offset = 0) {
  const opening = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r\n?|\n|$)/gm;
  opening.lastIndex = offset;
  for (let match = opening.exec(source); match; match = opening.exec(source)) {
    const fence = match[1] ?? "";
    const info = (match[2] ?? "").trim();
    if (fence[0] === "`" && info.includes("`")) continue;
    const closing = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`, "gm");
    closing.lastIndex = opening.lastIndex;
    const end = closing.exec(source);
    return {
      start: match.index,
      end: end ? closing.lastIndex : source.length,
      closed: !!end,
      language: info.split(/\s+/, 1)[0] ?? "",
      text: source.slice(opening.lastIndex, end?.index),
    };
  }
}
