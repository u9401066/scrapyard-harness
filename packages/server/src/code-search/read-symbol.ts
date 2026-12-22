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
  if (input.symbolName && !isTypeScriptFile(filePath))
    throw Error("Use startLine and endLine for this language");
  if (input.symbolName) {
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

// Read and mutation must resolve to the same declaration. Never select the
// first method in source order when several classes use the same name.
export function findNamedDeclaration(
  source: ts.SourceFile,
  symbolName: string,
): ts.Node | undefined {
  const matches: ts.Node[] = [];
  function visit(node: ts.Node) {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))
    ) {
      const name = node.name?.getText(source);
      const owner =
        ts.isMethodDeclaration(node) && ts.isClassLike(node.parent)
          ? node.parent.name?.text
          : undefined;
      if (name === symbolName || (owner && owner + "." + name === symbolName)) matches.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (matches.length > 1)
    throw new Error("Ambiguous symbol. Use ClassName.method or an explicit line range.");
  return matches[0];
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

export function isTypeScriptFile(filePath: string): boolean {
  return [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"].includes(
    path.extname(filePath),
  );
}
