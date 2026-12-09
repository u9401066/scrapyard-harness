import { promises as fs } from "node:fs";
import path from "node:path";
import type { SgNode } from "@ast-grep/napi";
import { Lang, parse, pattern } from "@ast-grep/napi";
import fg from "fast-glob";
import { resolveWorkspacePath } from "./workspace.js";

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
    language?: "typescript" | "tsx" | "javascript" | "jsx";
    maxResults: number;
  },
): Promise<AstMatch[]> {
  const globs = options.scope ? [options.scope] : extensionsForLanguage(options.language);
  const files = await fg(globs, {
    cwd: worktreePath,
    onlyFiles: true,
    unique: true,
    ignore: ["node_modules/**", "dist/**", ".git/**", "**/.env", "**/.env.*"],
  });
  const matches: AstMatch[] = [];
  for (const relative of files) {
    const lang = languageFromFile(relative, options.language);
    if (!lang) {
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

function languageFromFile(
  file: string,
  requested?: "typescript" | "tsx" | "javascript" | "jsx",
): Lang | undefined {
  if (requested === "typescript") {
    return Lang.TypeScript;
  }
  if (requested === "tsx") {
    return Lang.Tsx;
  }
  if (requested === "javascript" || requested === "jsx") {
    return Lang.JavaScript;
  }
  const extension = path.extname(file).toLowerCase();
  if (extension === ".ts") {
    return Lang.TypeScript;
  }
  if (extension === ".tsx") {
    return Lang.Tsx;
  }
  if (extension === ".js" || extension === ".jsx") {
    return Lang.JavaScript;
  }
  return undefined;
}

function extensionsForLanguage(language?: "typescript" | "tsx" | "javascript" | "jsx"): string[] {
  if (language === "typescript") {
    return ["**/*.ts"];
  }
  if (language === "tsx") {
    return ["**/*.tsx"];
  }
  if (language === "javascript") {
    return ["**/*.js"];
  }
  if (language === "jsx") {
    return ["**/*.jsx"];
  }
  return ["**/*.ts", "**/*.tsx", "**/*.js", "**/*.jsx"];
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
