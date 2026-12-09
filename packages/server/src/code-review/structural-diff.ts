import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import * as ts from "typescript";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import { resolveWorkspacePath } from "../code-search/workspace.js";

export type StructuralChangeKind = "added" | "deleted" | "modified" | "moved" | "renamed";

export type StructuralChange = {
  kind: StructuralChangeKind;
  entityKind: string;
  name: string;
  file: string;
  oldLine?: number;
  newLine?: number;
  detail: string;
};

export type StructuralFileDiff = {
  file: string;
  changes: StructuralChange[];
  formattingOnly: boolean;
  oldBytes: number;
  newBytes: number;
};

export type StructuralDiffReport = {
  base: string;
  files: StructuralFileDiff[];
  summary: {
    added: number;
    deleted: number;
    modified: number;
    moved: number;
    renamed: number;
    formattingOnlyFiles: number;
  };
  text: string;
};

type Entity = {
  key: string;
  kind: string;
  name: string;
  parent: string;
  signature: string;
  bodyHash: string;
  line: number;
  order: number;
};

export class StructuralDiffService {
  constructor(private readonly backend: GitWorktreeBackend) {}

  async compareWorktree(
    worktreePath: string,
    baseCommit: string,
    afterRef?: string,
  ): Promise<StructuralDiffReport> {
    const changed = await this.backend.runCommand(worktreePath, [
      "git",
      "diff",
      "--name-only",
      baseCommit,
      ...(afterRef ? [afterRef] : []),
      "--",
    ]);
    if (changed.exitCode !== 0) {
      throw new Error(changed.stderr);
    }
    const files: StructuralFileDiff[] = [];
    for (const file of changed.stdout.split("\n").filter(Boolean)) {
      const oldResult = await this.backend.runCommand(worktreePath, [
        "git",
        "show",
        `${baseCommit}:${file}`,
      ]);
      const oldText = oldResult.exitCode === 0 ? oldResult.stdout : "";
      let newText = "";
      if (afterRef) {
        const current = await this.backend.runCommand(worktreePath, [
          "git",
          "show",
          `${afterRef}:${file}`,
        ]);
        newText = current.exitCode === 0 ? current.stdout : "";
      } else {
        const currentPath = await resolveWorkspacePath(worktreePath, file).catch(() => null);
        newText = currentPath ? await fs.readFile(currentPath, "utf8").catch(() => "") : "";
      }
      files.push(compareFile(file, oldText, newText));
    }
    return report(baseCommit, files);
  }
}

export function compareFile(file: string, oldText: string, newText: string): StructuralFileDiff {
  if (![".ts", ".tsx", ".js", ".jsx"].includes(path.extname(file))) {
    return {
      file,
      changes:
        oldText === newText
          ? []
          : [
              {
                kind: "modified",
                entityKind: "file",
                name: file,
                file,
                detail: "non-structural file content changed",
              },
            ],
      formattingOnly: oldText === newText,
      oldBytes: Buffer.byteLength(oldText),
      newBytes: Buffer.byteLength(newText),
    };
  }
  const oldEntities = entities(file, oldText);
  const newEntities = entities(file, newText);
  const oldByKey = new Map(oldEntities.map((entity) => [entity.key, entity]));
  const newByKey = new Map(newEntities.map((entity) => [entity.key, entity]));
  const matchedOld = new Set<string>();
  const matchedNew = new Set<string>();
  const changes: StructuralChange[] = [];

  for (const [key, after] of newByKey) {
    const before = oldByKey.get(key);
    if (!before) {
      continue;
    }
    matchedOld.add(key);
    matchedNew.add(key);
    if (before.bodyHash !== after.bodyHash || before.signature !== after.signature) {
      changes.push({
        kind: "modified",
        entityKind: after.kind,
        name: after.name,
        file,
        oldLine: before.line,
        newLine: after.line,
        detail:
          before.signature !== after.signature
            ? `${before.signature} -> ${after.signature}`
            : "implementation changed",
      });
    } else if (before.order !== after.order) {
      changes.push({
        kind: "moved",
        entityKind: after.kind,
        name: after.name,
        file,
        oldLine: before.line,
        newLine: after.line,
        detail: `moved from line ${before.line} to ${after.line}`,
      });
    }
  }

  const oldUnmatched = oldEntities.filter((entity) => !matchedOld.has(entity.key));
  const newUnmatched = newEntities.filter((entity) => !matchedNew.has(entity.key));
  for (const after of newUnmatched) {
    const moved = oldUnmatched.find(
      (before) =>
        before.bodyHash === after.bodyHash &&
        before.kind === after.kind &&
        before.parent === after.parent,
    );
    if (moved) {
      matchedOld.add(moved.key);
      matchedNew.add(after.key);
      changes.push({
        kind: moved.name === after.name ? "moved" : "renamed",
        entityKind: after.kind,
        name: after.name,
        file,
        oldLine: moved.line,
        newLine: after.line,
        detail:
          moved.name === after.name
            ? `moved from line ${moved.line}`
            : `${moved.name} -> ${after.name}`,
      });
    }
  }
  for (const before of oldUnmatched) {
    if (!matchedOld.has(before.key)) {
      changes.push({
        kind: "deleted",
        entityKind: before.kind,
        name: before.name,
        file,
        oldLine: before.line,
        detail: before.signature,
      });
    }
  }
  for (const after of newUnmatched) {
    if (!matchedNew.has(after.key)) {
      changes.push({
        kind: "added",
        entityKind: after.kind,
        name: after.name,
        file,
        newLine: after.line,
        detail: after.signature,
      });
    }
  }
  return {
    file,
    changes,
    formattingOnly: oldText !== newText && changes.length === 0,
    oldBytes: Buffer.byteLength(oldText),
    newBytes: Buffer.byteLength(newText),
  };
}

function entities(file: string, text: string): Entity[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const printer = ts.createPrinter({
    removeComments: true,
    newLine: ts.NewLineKind.LineFeed,
  });
  const result: Entity[] = [];
  const visit = (node: ts.Node, parent = ""): void => {
    const kind = entityKind(node);
    const name = entityName(node, source);
    if (kind && name) {
      const printed = printer.printNode(ts.EmitHint.Unspecified, node, source);
      const signature = entitySignature(printed);
      const scopedName = parent ? `${parent}.${name}` : name;
      result.push({
        key: `${parent}|${kind}|${name}`,
        kind,
        name: scopedName,
        parent,
        signature,
        bodyHash: hash(entityCanonical(printed, name)),
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        order: result.length,
      });
      if (kind === "class") {
        ts.forEachChild(node, (child) => visit(child, scopedName));
        return;
      }
    }
    ts.forEachChild(node, (child) => visit(child, parent));
  };
  visit(source);
  return result;
}

function report(base: string, files: StructuralFileDiff[]): StructuralDiffReport {
  const counts = {
    added: 0,
    deleted: 0,
    modified: 0,
    moved: 0,
    renamed: 0,
    formattingOnlyFiles: files.filter((file) => file.formattingOnly).length,
  };
  const lines = [`Structural diff from ${base}:`];
  for (const file of files) {
    if (file.formattingOnly) {
      lines.push(`- ${file.file}: formatting only (no semantic entity change)`);
      continue;
    }
    for (const change of file.changes) {
      counts[change.kind] += 1;
      lines.push(
        `- ${file.file}: ${change.kind} ${change.entityKind} ${change.name}${
          change.oldLine ? ` @${change.oldLine}` : ""
        }${change.newLine ? ` -> @${change.newLine}` : ""}: ${change.detail}`,
      );
    }
  }
  if (files.length === 0) {
    lines.push("- no tracked source changes");
  }
  return {
    base,
    files,
    summary: counts,
    text: lines.join("\n"),
  };
}

function entityKind(node: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(node)) return "function";
  if (ts.isClassDeclaration(node)) return "class";
  if (ts.isMethodDeclaration(node)) return "method";
  if (ts.isInterfaceDeclaration(node)) return "interface";
  if (ts.isTypeAliasDeclaration(node)) return "type";
  return undefined;
}

function entityName(node: ts.Node, source: ts.SourceFile): string | undefined {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node)
  ) {
    return node.name?.getText(source);
  }
  return undefined;
}

function canonical(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function entitySignature(text: string): string {
  const normalized = canonical(text);
  return normalized.split("{", 1)[0]?.trim().slice(0, 220) || normalized.slice(0, 220);
}

function entityCanonical(text: string, name: string): string {
  return canonical(text).replace(new RegExp(`\\b${escapeRegExp(name)}\\b`, "g"), "__entity__");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
