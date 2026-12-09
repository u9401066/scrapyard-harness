import { promises as fs } from "node:fs";
import path from "node:path";
import type { ReadSymbolInput } from "@scrapyard/protocol";
import * as ts from "typescript";
import { relativePath, resolveWorkspacePath } from "./workspace.js";

export type ReadSymbolResult = {
  file: string;
  symbol?: string;
  startLine: number;
  endLine: number;
  content: string;
};

export async function readSymbol(
  worktreePath: string,
  input: ReadSymbolInput,
): Promise<ReadSymbolResult> {
  const filePath = await resolveWorkspacePath(worktreePath, input.filePath);
  const text = await fs.readFile(filePath, "utf8");
  const lines = text.split("\n");
  if (input.symbolName && isTypeScriptFile(filePath)) {
    const source = ts.createSourceFile(
      filePath,
      text,
      ts.ScriptTarget.Latest,
      true,
      filePath.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const declaration = findNamedDeclaration(source, input.symbolName);
    if (!declaration) {
      throw new Error(
        `symbol ${JSON.stringify(input.symbolName)} was not found in ${input.filePath}`,
      );
    }
    const start = source.getLineAndCharacterOfPosition(declaration.getStart(source)).line;
    const end = source.getLineAndCharacterOfPosition(declaration.getEnd()).line;
    return {
      file: relativePath(worktreePath, filePath),
      symbol: input.symbolName,
      startLine: start + 1,
      endLine: end + 1,
      content: contextLines(lines, start, end, input.includeContext),
    };
  }
  const startLine = input.startLine ?? 1;
  const endLine = input.endLine ?? lines.length;
  if (startLine < 1 || endLine > lines.length) {
    throw new Error(`line range exceeds ${input.filePath} (${lines.length} lines)`);
  }
  return {
    file: relativePath(worktreePath, filePath),
    startLine,
    endLine,
    content: contextLines(lines, startLine - 1, endLine - 1, input.includeContext),
  };
}

function findNamedDeclaration(source: ts.SourceFile, symbolName: string): ts.Node | undefined {
  let match: ts.Node | undefined;
  const visit = (node: ts.Node): void => {
    if (match) {
      return;
    }
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isMethodDeclaration(node)) &&
      node.name?.getText(source) === symbolName
    ) {
      match = node;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return match;
}

function contextLines(
  lines: string[],
  start: number,
  end: number,
  includeContext: boolean,
): string {
  const contextStart = includeContext ? Math.max(0, start - 3) : start;
  const contextEnd = includeContext ? Math.min(lines.length - 1, end + 3) : end;
  return lines
    .slice(contextStart, contextEnd + 1)
    .map((line, index) => `${String(contextStart + index + 1).padStart(5, " ")} | ${line}`)
    .join("\n");
}

function isTypeScriptFile(filePath: string): boolean {
  return [".ts", ".tsx", ".js", ".jsx"].includes(path.extname(filePath));
}
