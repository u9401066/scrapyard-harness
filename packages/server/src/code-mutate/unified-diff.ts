type DiffOp = {
  kind: "equal" | "delete" | "insert";
  line: string;
};

const MAX_LCS_CELLS = 2_000_000;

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
  const ops = diffLines(oldLines, newLines);
  const hunks = buildHunks(ops, 3);
  if (hunks.length === 0) {
    return "";
  }
  const header = [
    `diff --git ${oldFileName} ${newFileName}`,
    ...(oldFileName === "/dev/null" ? ["new file mode 100644"] : []),
    ...(newFileName === "/dev/null" ? ["deleted file mode 100644"] : []),
    `--- ${oldFileName}`,
    `+++ ${newFileName}`,
  ];
  return `${[...header, ...hunks].join("\n")}\n`;
}

function diffLines(oldLines: string[], newLines: string[]): DiffOp[] {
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
  const prefixOps: DiffOp[] = oldLines.slice(0, prefix).map((line) => ({ kind: "equal", line }));
  const oldMid = oldLines.slice(prefix, oldLines.length - suffix);
  const newMid = newLines.slice(prefix, newLines.length - suffix);
  const suffixOps: DiffOp[] = oldLines
    .slice(oldLines.length - suffix)
    .map((line) => ({ kind: "equal", line }));

  const midOps =
    oldMid.length * newMid.length <= MAX_LCS_CELLS
      ? lcsDiff(oldMid, newMid)
      : [
          ...oldMid.map((line) => ({ kind: "delete" as const, line })),
          ...newMid.map((line) => ({ kind: "insert" as const, line })),
        ];
  return [...prefixOps, ...midOps, ...suffixOps];
}

function lcsDiff(oldLines: string[], newLines: string[]): DiffOp[] {
  const rows = oldLines.length;
  const cols = newLines.length;
  const width = cols + 1;
  const dp = new Int32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        dp[i * width + j] = (dp[(i + 1) * width + (j + 1)] ?? 0) + 1;
      } else {
        dp[i * width + j] = Math.max(dp[(i + 1) * width + j] ?? 0, dp[i * width + (j + 1)] ?? 0);
      }
    }
  }
  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ kind: "equal", line: oldLines[i] as string });
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + (j + 1)] ?? 0)) {
      ops.push({ kind: "delete", line: oldLines[i] as string });
      i += 1;
    } else {
      ops.push({ kind: "insert", line: newLines[j] as string });
      j += 1;
    }
  }
  while (i < rows) {
    ops.push({ kind: "delete", line: oldLines[i] as string });
    i += 1;
  }
  while (j < cols) {
    ops.push({ kind: "insert", line: newLines[j] as string });
    j += 1;
  }
  return ops;
}

function buildHunks(ops: DiffOp[], contextLines: number): string[] {
  const changedIndices: number[] = [];
  ops.forEach((op, index) => {
    if (op.kind !== "equal") {
      changedIndices.push(index);
    }
  });
  if (changedIndices.length === 0) {
    return [];
  }
  const groups: { start: number; end: number }[] = [];
  let groupStart = Math.max(0, (changedIndices[0] as number) - contextLines);
  let groupEnd = Math.min(ops.length - 1, (changedIndices[0] as number) + contextLines);
  for (let idx = 1; idx < changedIndices.length; idx += 1) {
    const changeIndex = changedIndices[idx] as number;
    const nextStart = Math.max(0, changeIndex - contextLines);
    const nextEnd = Math.min(ops.length - 1, changeIndex + contextLines);
    if (nextStart <= groupEnd + 1) {
      groupEnd = Math.max(groupEnd, nextEnd);
    } else {
      groups.push({ start: groupStart, end: groupEnd });
      groupStart = nextStart;
      groupEnd = nextEnd;
    }
  }
  groups.push({ start: groupStart, end: groupEnd });

  const oldLineAt: number[] = [];
  const newLineAt: number[] = [];
  let oldLine = 1;
  let newLine = 1;
  for (const op of ops) {
    oldLineAt.push(oldLine);
    newLineAt.push(newLine);
    if (op.kind !== "insert") {
      oldLine += 1;
    }
    if (op.kind !== "delete") {
      newLine += 1;
    }
  }

  const output: string[] = [];
  for (const group of groups) {
    const slice = ops.slice(group.start, group.end + 1);
    const oldCount = slice.filter((op) => op.kind !== "insert").length;
    const newCount = slice.filter((op) => op.kind !== "delete").length;
    const rawOldStart = oldLineAt[group.start] ?? 1;
    const rawNewStart = newLineAt[group.start] ?? 1;
    const oldStart = oldCount === 0 ? rawOldStart - 1 : rawOldStart;
    const newStart = newCount === 0 ? rawNewStart - 1 : rawNewStart;
    output.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of slice) {
      const prefix = op.kind === "equal" ? " " : op.kind === "delete" ? "-" : "+";
      output.push(`${prefix}${op.line}`);
    }
  }
  return output;
}

function splitLines(text: string): string[] {
  if (!text) {
    return [];
  }
  const normalized = text.replaceAll("\r\n", "\n");
  const lines = normalized.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  return lines;
}
