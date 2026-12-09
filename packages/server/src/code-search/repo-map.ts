import { promises as fs } from "node:fs";
import * as ts from "typescript";
import { resolveWorkspacePath, trackedSourceFiles } from "./workspace.js";

export type RepoMapEntity = {
  file: string;
  name: string;
  kind: "class" | "function" | "interface" | "type" | "enum" | "method" | "const";
  line: number;
  signature: string;
};

export type RepoMap = {
  text: string;
  entities: RepoMapEntity[];
  tokenEstimate: number;
  truncated: boolean;
};

export async function buildRepoMap(
  worktreePath: string,
  options: { path?: string; maxTokens: number },
): Promise<RepoMap> {
  const prefix = options.path && options.path !== "." ? options.path.replace(/\/$/, "") : "";
  const files = (await trackedSourceFiles(worktreePath)).filter(
    (file) => !prefix || file === prefix || file.startsWith(`${prefix}/`),
  );
  const entities: RepoMapEntity[] = [];
  for (const file of files) {
    const absolute = await resolveWorkspacePath(worktreePath, file);
    const sourceText = await fs.readFile(absolute, "utf8");
    const kind = scriptKind(file);
    const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, kind);
    for (const statement of source.statements) {
      entities.push(...statementEntities(file, source, statement));
    }
  }

  const characterBudget = Math.max(400, options.maxTokens * 4);
  const grouped = new Map<string, RepoMapEntity[]>();
  for (const entity of entities) {
    grouped.set(entity.file, [...(grouped.get(entity.file) ?? []), entity]);
  }
  const lines: string[] = [];
  let characters = 0;
  let truncated = false;
  for (const [file, fileEntities] of grouped) {
    const header = `## ${file}`;
    if (characters + header.length + 1 > characterBudget) {
      truncated = true;
      break;
    }
    lines.push(header);
    characters += header.length + 1;
    for (const entity of fileEntities) {
      const line = `- L${entity.line} ${entity.kind} ${entity.signature}`;
      if (characters + line.length + 1 > characterBudget) {
        truncated = true;
        break;
      }
      lines.push(line);
      characters += line.length + 1;
    }
    if (truncated) {
      break;
    }
  }
  return {
    text: lines.join("\n"),
    entities,
    tokenEstimate: Math.ceil(characters / 4),
    truncated,
  };
}

function statementEntities(
  file: string,
  source: ts.SourceFile,
  node: ts.Statement,
): RepoMapEntity[] {
  const isExported =
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ??
      false);
  if (!isExported) {
    return [];
  }
  if (ts.isVariableStatement(node)) {
    const entities: RepoMapEntity[] = [];
    for (const declaration of node.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) {
        continue;
      }
      const line = source.getLineAndCharacterOfPosition(declaration.getStart(source)).line + 1;
      const isFunctionLike =
        declaration.initializer !== undefined &&
        (ts.isArrowFunction(declaration.initializer) ||
          ts.isFunctionExpression(declaration.initializer));
      entities.push({
        file,
        name: declaration.name.text,
        kind: isFunctionLike ? "function" : "const",
        line,
        signature: variableSignature(declaration, source),
      });
    }
    return entities;
  }
  const name = declarationName(node);
  if (!name) {
    return [];
  }
  const kind = declarationKind(node);
  if (!kind) {
    return [];
  }
  const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const entities: RepoMapEntity[] = [
    {
      file,
      name,
      kind,
      line,
      signature: signatureLine(node, source),
    },
  ];
  if (ts.isClassDeclaration(node)) {
    for (const member of node.members) {
      if (
        !ts.isMethodDeclaration(member) &&
        !ts.isGetAccessorDeclaration(member) &&
        !ts.isSetAccessorDeclaration(member)
      ) {
        continue;
      }
      const methodName = member.name?.getText(source);
      if (!methodName) {
        continue;
      }
      entities.push({
        file,
        name: `${name}.${methodName}`,
        kind: "method",
        line: source.getLineAndCharacterOfPosition(member.getStart(source)).line + 1,
        signature: signatureLine(member, source),
      });
    }
  }
  return entities;
}

function declarationName(node: ts.Statement): string | undefined {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node)
  ) {
    return node.name?.getText();
  }
  return undefined;
}

function declarationKind(node: ts.Statement): RepoMapEntity["kind"] | undefined {
  if (ts.isFunctionDeclaration(node)) {
    return "function";
  }
  if (ts.isClassDeclaration(node)) {
    return "class";
  }
  if (ts.isInterfaceDeclaration(node)) {
    return "interface";
  }
  if (ts.isTypeAliasDeclaration(node)) {
    return "type";
  }
  if (ts.isEnumDeclaration(node)) {
    return "enum";
  }
  return undefined;
}

function signatureLine(node: ts.Node, source: ts.SourceFile): string {
  const text = node.getText(source);
  const first = text.split("\n", 1)[0]?.trim() ?? "";
  return first.replace(/\{$/, "").trim().slice(0, 220);
}

function variableSignature(declaration: ts.VariableDeclaration, source: ts.SourceFile): string {
  const name = declaration.name.getText(source);
  const typeText = declaration.type ? `: ${declaration.type.getText(source)}` : "";
  if (
    declaration.initializer &&
    (ts.isArrowFunction(declaration.initializer) ||
      ts.isFunctionExpression(declaration.initializer))
  ) {
    const params = declaration.initializer.parameters
      .map((parameter) => parameter.getText(source))
      .join(", ");
    const returnType = declaration.initializer.type
      ? `: ${declaration.initializer.type.getText(source)}`
      : "";
    return `export const ${name}${typeText} = (${params})${returnType} => ...`.slice(0, 180);
  }
  return `export const ${name}${typeText}`.slice(0, 180);
}

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith(".tsx") || file.endsWith(".jsx")) {
    return ts.ScriptKind.TSX;
  }
  if (file.endsWith(".ts")) {
    return ts.ScriptKind.TS;
  }
  return ts.ScriptKind.JS;
}
