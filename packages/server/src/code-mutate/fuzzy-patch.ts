import { promises as fs } from "node:fs";
import path from "node:path";
import type { ApplyPatchInput } from "@scrapyard/protocol";
import * as ts from "typescript";
import { resolveWorkspacePath } from "../code-search/workspace.js";
import { createUnifiedPatch } from "./unified-diff.js";

export type PreparedPatch = {
  patch: string;
  oldContent: string | null;
  newContent: string | null;
  strategy: "unified" | "fuzzy-create" | "fuzzy-update";
};

export async function prepareFuzzyPatch(
  worktreePath: string,
  input: ApplyPatchInput,
): Promise<PreparedPatch> {
  const filePath = await resolveOptionalWorkspacePath(
    worktreePath,
    input.filePath,
    input.action === "create",
  );
  if (input.action === "delete") {
    const oldContent = await fs.readFile(filePath, "utf8");
    return {
      patch: createUnifiedPatch(`a/${input.filePath}`, "/dev/null", oldContent, ""),
      oldContent,
      newContent: null,
      strategy: "fuzzy-update",
    };
  }
  if (!input.patch) {
    throw new Error("patch is required for create/update");
  }
  if (isUnifiedPatch(input.patch)) {
    if (!patchTargets(input.patch, input.filePath)) {
      throw new Error(`unified patch does not target ${JSON.stringify(input.filePath)}`);
    }
    return {
      patch: input.patch,
      oldContent: input.action === "create" ? null : await fs.readFile(filePath, "utf8"),
      newContent: null,
      strategy: "unified",
    };
  }
  if (input.action === "create") {
    if (await fileExists(filePath)) {
      throw new Error(`${input.filePath} already exists`);
    }
    return {
      patch: createUnifiedPatch("/dev/null", `b/${input.filePath}`, "", input.patch),
      oldContent: null,
      newContent: input.patch,
      strategy: "fuzzy-create",
    };
  }
  const oldContent = await fs.readFile(filePath, "utf8");
  const newContent = applyFuzzyHunks(
    input.filePath,
    oldContent,
    parseReplacementHunks(input.patch),
    input.targetSymbol,
  );
  return {
    patch: createUnifiedPatch(`a/${input.filePath}`, `b/${input.filePath}`, oldContent, newContent),
    oldContent,
    newContent,
    strategy: "fuzzy-update",
  };
}

export function parseReplacementHunks(patch: string): {
  search: string;
  replace: string;
}[] {
  const searchReplace = [
    ...patch.matchAll(
      /<<<<<<< SEARCH\r?\n([\s\S]*?)\r?\n=======\r?\n([\s\S]*?)\r?\n>>>>>>> REPLACE/g,
    ),
  ].map((match) => ({
    search: match[1] ?? "",
    replace: match[2] ?? "",
  }));
  if (searchReplace.length > 0) {
    return searchReplace;
  }
  const hunks: { search: string; replace: string }[] = [];
  let oldLines: string[] = [];
  let newLines: string[] = [];
  for (const line of patch.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("@@") && (oldLines.length > 0 || newLines.length > 0)) {
      hunks.push({ search: oldLines.join("\n"), replace: newLines.join("\n") });
      oldLines = [];
      newLines = [];
      continue;
    }
    if (
      line.startsWith("***") ||
      line.startsWith("diff --git ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ")
    ) {
      continue;
    }
    if (line.startsWith("-")) {
      oldLines.push(line.slice(1));
    } else if (line.startsWith("+")) {
      newLines.push(line.slice(1));
    } else if (line.startsWith(" ")) {
      oldLines.push(line.slice(1));
      newLines.push(line.slice(1));
    }
  }
  if (oldLines.length > 0 || newLines.length > 0) {
    hunks.push({ search: oldLines.join("\n"), replace: newLines.join("\n") });
  }
  if (hunks.length === 0) {
    throw new Error("patch must be a unified diff or contain SEARCH/REPLACE or Codex-style hunks");
  }
  return hunks;
}

function applyFuzzyHunks(
  filePath: string,
  source: string,
  hunks: { search: string; replace: string }[],
  targetSymbol: string | undefined,
): string {
  let content = source;
  for (const hunk of hunks) {
    const match = locateHunk(filePath, content, hunk.search, targetSymbol);
    const replacement = match.reindent
      ? adjustIndentation(content.slice(match.start, match.end), hunk.search, hunk.replace)
      : hunk.replace;
    content = `${content.slice(0, match.start)}${replacement}${content.slice(match.end)}`;
  }
  return content;
}

function locateHunk(
  filePath: string,
  content: string,
  search: string,
  targetSymbol: string | undefined,
): { start: number; end: number; reindent: boolean } {
  if (!search) {
    throw new Error("empty fuzzy search blocks are not supported");
  }
  const symbolSpan = targetSymbol ? resolveSymbolSpan(filePath, content, targetSymbol) : null;
  const inScope = (match: { start: number; end: number }) =>
    symbolSpan === null ? true : match.start >= symbolSpan.start && match.end <= symbolSpan.end;

  const direct: { start: number; end: number }[] = [];
  let offset = 0;
  while (offset < content.length) {
    const index = content.indexOf(search, offset);
    if (index < 0) {
      break;
    }
    direct.push({ start: index, end: index + search.length });
    offset = index + Math.max(1, search.length);
  }
  const scoped = direct.filter(inScope);
  if (scoped.length === 1) {
    return { ...(scoped[0] as { start: number; end: number }), reindent: false };
  }
  if (direct.length === 1) {
    return { ...(direct[0] as { start: number; end: number }), reindent: false };
  }

  const lines = content.split("\n");
  const searchLines = search.split("\n");

  // Tier 2: right-trimmed line match (trailing whitespace insensitive).
  const rtrimmedSearch = searchLines.map((line) => line.trimEnd()).join("\n");
  const rtrimmedMatches = scanLineMatches(
    lines,
    searchLines.length,
    (windowLines) => windowLines.map((line) => line.trimEnd()).join("\n") === rtrimmedSearch,
  );
  const rtrimmedScoped = rtrimmedMatches.filter(inScope);
  if (rtrimmedScoped.length === 1) {
    return { ...(rtrimmedScoped[0] as { start: number; end: number }), reindent: false };
  }

  // Tier 3: trimmed-line match with indentation preservation on apply.
  const normalizedSearch = normalizeLines(search);
  const approximate = scanLineMatches(
    lines,
    searchLines.length,
    (windowLines) => normalizeLines(windowLines.join("\n")) === normalizedSearch,
  );
  const approximateScoped = approximate.filter(inScope);
  if (approximateScoped.length === 1) {
    return { ...(approximateScoped[0] as { start: number; end: number }), reindent: true };
  }

  const snippet = search.slice(0, 240).replaceAll("\n", "\\n");
  throw new Error(
    `fuzzy patch block matched ${Math.max(scoped.length, rtrimmedScoped.length, approximateScoped.length)} locations; provide targetSymbol or more context: ${snippet}`,
  );
}

function scanLineMatches(
  lines: string[],
  windowSize: number,
  predicate: (windowLines: string[]) => boolean,
): { start: number; end: number }[] {
  const matches: { start: number; end: number }[] = [];
  for (let index = 0; index <= lines.length - windowSize; index += 1) {
    if (predicate(lines.slice(index, index + windowSize))) {
      const start = characterOffset(lines, index);
      const end =
        characterOffset(lines, index + windowSize) - (index + windowSize < lines.length ? 1 : 0);
      matches.push({ start, end });
    }
  }
  return matches;
}

function resolveSymbolSpan(
  filePath: string,
  content: string,
  targetSymbol: string,
): { start: number; end: number } | null {
  const ext = path.extname(filePath).toLowerCase();
  if ([".ts", ".tsx", ".js", ".jsx"].includes(ext)) {
    const source = ts.createSourceFile(
      filePath,
      content,
      ts.ScriptTarget.Latest,
      true,
      ext.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    let span: { start: number; end: number } | null = null;
    const visit = (node: ts.Node): void => {
      if (span) {
        return;
      }
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isClassDeclaration(node) ||
          ts.isInterfaceDeclaration(node) ||
          ts.isTypeAliasDeclaration(node) ||
          ts.isEnumDeclaration(node) ||
          ts.isMethodDeclaration(node)) &&
        node.name?.getText(source) === targetSymbol
      ) {
        span = { start: node.getStart(source), end: node.getEnd() };
        return;
      }
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === targetSymbol
      ) {
        span = { start: node.getStart(source), end: node.getEnd() };
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (span) {
      return span;
    }
  }
  const index = content.indexOf(targetSymbol);
  return index >= 0 ? { start: index, end: content.length } : null;
}

function adjustIndentation(matchedText: string, searchText: string, replaceText: string): string {
  const actualIndent = leadingIndent(matchedText);
  const searchIndent = leadingIndent(searchText);
  if (actualIndent === searchIndent) {
    return replaceText;
  }
  return replaceText
    .split("\n")
    .map((line) => {
      if (!line.trim()) {
        return line;
      }
      const stripped = line.startsWith(searchIndent)
        ? line.slice(searchIndent.length)
        : line.trimStart();
      return `${actualIndent}${stripped}`;
    })
    .join("\n");
}

function leadingIndent(text: string): string {
  const firstNonEmpty = text.split("\n").find((line) => line.trim().length > 0) ?? "";
  return firstNonEmpty.match(/^\s*/)?.[0] ?? "";
}

function normalizeLines(value: string): string {
  return value
    .split("\n")
    .map((line) => line.trim())
    .join("\n");
}

function characterOffset(lines: string[], lineIndex: number): number {
  return lines.slice(0, lineIndex).reduce((sum, line) => sum + line.length + 1, 0);
}

function isUnifiedPatch(patch: string): boolean {
  return patch.includes("diff --git ") || patch.includes("\n--- ") || patch.startsWith("--- ");
}

function patchTargets(patch: string, filePath: string): boolean {
  return patch
    .split("\n")
    .some((line) => line === `--- a/${filePath}` || line === `+++ b/${filePath}`);
}

async function resolveOptionalWorkspacePath(
  worktreePath: string,
  filePath: string,
  allowMissing: boolean,
): Promise<string> {
  const candidate = path.resolve(worktreePath, filePath);
  const relative = path.relative(worktreePath, candidate);
  if (relative === ".." || relative.startsWith(`..${path.sep}`)) {
    throw new Error("filePath escapes the session worktree");
  }
  if (allowMissing) {
    const root = await fs.realpath(worktreePath);
    let parent = path.dirname(candidate);
    while (!(await directoryExists(parent))) {
      const next = path.dirname(parent);
      if (next === parent) {
        throw new Error("could not resolve a safe parent directory");
      }
      parent = next;
    }
    const realParent = await fs.realpath(parent);
    if (
      path.relative(root, realParent) === ".." ||
      path.relative(root, realParent).startsWith(`..${path.sep}`)
    ) {
      throw new Error("filePath parent escapes the session worktree");
    }
    return candidate;
  }
  return resolveWorkspacePath(worktreePath, filePath);
}

async function directoryExists(directory: string): Promise<boolean> {
  try {
    return (await fs.stat(directory)).isDirectory();
  } catch {
    return false;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}
