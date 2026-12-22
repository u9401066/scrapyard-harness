import { promises as fs } from "node:fs";
import path from "node:path";
import type { SgNode } from "@ast-grep/napi";
import { Lang, parse } from "@ast-grep/napi";
import type { AstRewriteInput } from "@scrapyard/protocol";
import fg from "fast-glob";
import { resolveWorkspacePath } from "../code-search/workspace.js";
import { createUnifiedPatch } from "./unified-diff.js";

export type AstRewritePreview = {
  files: string[];
  matchCount: number;
  patch: string;
  diffs: { file: string; matches: number; patch: string }[];
};

export async function prepareAstRewrite(
  worktreePath: string,
  input: AstRewriteInput,
): Promise<AstRewritePreview> {
  const files = await fg(input.scope, {
    cwd: worktreePath,
    onlyFiles: true,
    unique: true,
    ignore: ["node_modules/**", "dist/**", ".git/**"],
  });
  const language = languageFromInput(input.lang);
  const diffs: AstRewritePreview["diffs"] = [];
  let matchCount = 0;
  for (const relative of files) {
    if (!matchesLanguage(relative, input.lang)) {
      continue;
    }
    const absolute = await resolveWorkspacePath(worktreePath, relative);
    const source = await fs.readFile(absolute, "utf8");
    const root = parse(language, source).root();
    const matches = root.findAll(input.pattern);
    if (matches.length === 0) {
      continue;
    }
    const edits = matches.map((node) => {
      const replacement = renderRewrite(input.rewrite, node);
      return node.replace(replacement);
    });
    const rewritten = root.commitEdits(edits);
    const patch = createUnifiedPatch(`a/${relative}`, `b/${relative}`, source, rewritten);
    diffs.push({ file: relative, matches: matches.length, patch });
    matchCount += matches.length;
  }
  return {
    files: diffs.map((entry) => entry.file),
    matchCount,
    patch: diffs.map((entry) => entry.patch).join(""),
    diffs,
  };
}

function renderRewrite(template: string, node: SgNode): string {
  return template.replace(/\$\$\$([A-Z][A-Z0-9_]*)|\$([A-Z][A-Z0-9_]*)/g, (_, multi, one) => {
    if (multi) {
      return node
        .getMultipleMatches(multi)
        .map((match) => match.text())
        .join(", ");
    }
    return node.getMatch(one)?.text() ?? `$${one}`;
  });
}

function languageFromInput(language: AstRewriteInput["lang"]): Lang {
  if (language === "typescript") {
    return Lang.TypeScript;
  }
  if (language === "tsx") {
    return Lang.Tsx;
  }
  return Lang.JavaScript;
}

function matchesLanguage(file: string, language: AstRewriteInput["lang"]): boolean {
  const extension = path.extname(file).toLowerCase();
  if (language === "typescript") {
    return extension === ".ts" || extension === ".mts" || extension === ".cts";
  }
  if (language === "tsx") {
    return extension === ".tsx";
  }
  return (
    extension === ".js" || extension === ".jsx" || extension === ".mjs" || extension === ".cjs"
  );
}
