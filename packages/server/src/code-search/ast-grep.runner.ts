import { promises as fs } from "node:fs";
import type { SgNode } from "@ast-grep/napi";
import { Lang, parse, pattern } from "@ast-grep/napi";
import fg from "fast-glob";
import { type ScriptLanguage, scriptGlobs, scriptLanguage } from "./script-files.js";
import { searchGlobs } from "./search-scope.js";
import { isSensitiveFile, resolveWorkspacePath, searchExclusions } from "./workspace.js";

export type AstMatch = {
  file: string;
  line: number;
  column: number;
  endLine: number;
  kind: string;
  text: string;
  scope?: string;
};

export async function searchAst(
  worktreePath: string,
  query: string,
  options: {
    scope?: string;
    language?: ScriptLanguage;
    maxResults: number;
  },
): Promise<AstMatch[]> {
  let globs = options.scope ? searchGlobs(options.scope) : scriptGlobs(options.language);
  const globOptions = {
    cwd: worktreePath,
    onlyFiles: true,
    followSymbolicLinks: false,
    extglob: false,
    braceExpansion: false,
    caseSensitiveMatch: !!options.scope,
    unique: true,
    ignore: searchExclusions,
  };
  // A bare path may point to a single file. Never scan a file as a directory.
  const [literal, descendants] = globs;
  if (literal && descendants === `${literal}/**`) {
    const [entry] = await fg(literal, { ...globOptions, onlyFiles: false, markDirectories: true });
    if (!entry) return [];
    globs = [entry.endsWith("/") ? descendants : literal];
  }
  const files = await fg(globs, globOptions);
  const matches: AstMatch[] = [];
  for (const relative of files) {
    const lang = languageFromFile(relative, options.language);
    if (!lang || isSensitiveFile(relative)) {
      continue;
    }
    const filePath = await resolveWorkspacePath(worktreePath, relative);
    const source = await fs.readFile(filePath, "utf8");
    const root = parse(lang, source).root();
    const matcher = pattern(lang, query);
    for (const node of root.findAll(matcher)) {
      matches.push(formatMatch(relative, node));
      if (matches.length >= options.maxResults) {
        return matches;
      }
    }
  }
  return matches;
}

export async function astContextAt(
  worktreePath: string,
  file: string,
  line: number,
): Promise<string | undefined> {
  const language = languageFromFile(file);
  if (!language) {
    return undefined;
  }
  const source = await fs.readFile(await resolveWorkspacePath(worktreePath, file), "utf8");
  const root = parse(language, source).root();
  const contextual = collectContextNodes(root, line - 1)
    .filter(
      (node) => /function|method|class/.test(String(node.kind())) && node.text().length <= 2_000,
    )
    .sort((left, right) => left.text().length - right.text().length)[0];
  return contextual ? `${contextual.kind()} ${firstSignatureLine(contextual.text())}` : undefined;
}

function formatMatch(file: string, node: SgNode): AstMatch {
  const range = node.range();
  const ancestors = node
    .ancestors()
    .filter((ancestor) => /function|method|class/.test(String(ancestor.kind())))
    .reverse();
  return {
    file,
    line: range.start.line + 1,
    column: range.start.column + 1,
    endLine: range.end.line + 1,
    kind: String(node.kind()),
    text: node.text().slice(0, 500),
    ...(ancestors[0]
      ? {
          scope: `${ancestors[0].kind()} ${firstSignatureLine(ancestors[0].text())}`,
        }
      : {}),
  };
}

function languageFromFile(file: string, requested?: ScriptLanguage): Lang | undefined {
  const detected = scriptLanguage(file);
  if (!detected || (requested && requested !== detected)) return undefined;
  if (detected === "typescript") return Lang.TypeScript;
  if (detected === "tsx") return Lang.Tsx;
  return Lang.JavaScript;
}

function firstSignatureLine(text: string): string {
  return text.split("\n", 1)[0]?.trim().slice(0, 180) ?? "";
}

function collectContextNodes(node: SgNode, line: number): SgNode[] {
  const range = node.range();
  if (range.start.line > line || range.end.line < line) {
    return [];
  }
  return [node, ...node.namedChildren().flatMap((child) => collectContextNodes(child, line))];
}
