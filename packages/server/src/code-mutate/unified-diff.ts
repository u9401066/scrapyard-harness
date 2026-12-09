export function createUnifiedPatch(
  oldFileName: string,
  newFileName: string,
  oldText: string,
  newText: string,
): string {
  if (oldText === newText) {
    return "";
  }
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const oldMiddle = oldLines.slice(prefix, oldLines.length - suffix);
  const newMiddle = newLines.slice(prefix, newLines.length - suffix);
  const contextLines = 3;
  const prefixContext = oldLines.slice(Math.max(0, prefix - contextLines), prefix);
  const suffixContext = oldLines.slice(
    oldLines.length - suffix,
    Math.min(oldLines.length, oldLines.length - suffix + contextLines),
  );
  const oldHunkLines = prefixContext.length + oldMiddle.length + suffixContext.length;
  const newHunkLines = prefixContext.length + newMiddle.length + suffixContext.length;
  const windowStart = Math.max(0, prefix - contextLines);
  const oldStart = oldHunkLines === 0 ? windowStart : windowStart + 1;
  const newStart = newHunkLines === 0 ? windowStart : windowStart + 1;
  const body = [
    `diff --git ${oldFileName} ${newFileName}`,
    ...(oldFileName === "/dev/null" ? ["new file mode 100644"] : []),
    ...(newFileName === "/dev/null" ? ["deleted file mode 100644"] : []),
    `--- ${oldFileName}`,
    `+++ ${newFileName}`,
    `@@ -${oldStart},${oldHunkLines} +${newStart},${newHunkLines} @@`,
    ...prefixContext.map((line) => ` ${line}`),
    ...oldMiddle.map((line) => `-${line}`),
    ...newMiddle.map((line) => `+${line}`),
    ...suffixContext.map((line) => ` ${line}`),
  ];
  return `${body.join("\n")}\n`;
}

function splitLines(text: string): string[] {
  const normalized = text.replaceAll("\r\n", "\n");
  const lines = normalized.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  return lines;
}
