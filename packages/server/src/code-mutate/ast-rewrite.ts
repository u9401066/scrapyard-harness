import { promises as fs } from "node:fs";
import type { SgNode } from "@ast-grep/napi";
import { Lang, parse } from "@ast-grep/napi";
import type { AstRewriteInput } from "@scrapyard/protocol";
import fg from "fast-glob";
import { scriptLanguage } from "../code-search/script-files.js";
import { isSensitiveFile, resolveWorkspacePath } from "../code-search/workspace.js";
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
    followSymbolicLinks: false,
    unique: true,
    ignore: ["node_modules/**", "dist/**", ".git/**"],
  });
  const language = languageFromInput(input.lang);
  const diffs: AstRewritePreview["diffs"] = [];
  let matchCount = 0;
  for (const relative of files) {
    const detected = scriptLanguage(relative);
    // The rewrite protocol has one JavaScript parser for both JS and JSX.
    if (
      isSensitiveFile(relative) ||
      (detected !== input.lang && !(input.lang === "javascript" && detected === "jsx"))
    ) {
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
      const replacement = renderRewrite(input, node, source);
      return node.replace(replacement);
    });
    edits.sort((a, b) => a.startPos - b.startPos);
    for (const [index, edit] of edits.entries()) {
      const prior = edits[index - 1];
      if (prior && edit.startPos < prior.endPos)
        throw Error(
          "Overlapping AST matches. Narrow the pattern or edit the nested call separately.",
        );
    }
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

function renderRewrite(input: AstRewriteInput, node: SgNode, source: string): string {
  return input.rewrite.replace(
    /\$\$\$([A-Z][A-Z0-9_]*)|\$([A-Z][A-Z0-9_]*)/g,
    (token, multi, one) => {
      if (!multi) return node.getMatch(one)?.text() ?? token;
      // ast-grep already includes separators and comments. Joining tokens both
      // duplicates commas and loses whitespace between the original arguments.
      const captured = node.getMultipleMatches(multi);
      const args = node.field("arguments");
      const children = args?.children().slice(1, -1);
      if (
        args &&
        children &&
        input.pattern.includes("(" + token + ")") &&
        children.length === captured.length &&
        children.every((child, i) => child.id() === captured[i]?.id())
      ) {
        return args.text().slice(1, -1);
      }
      const first = captured.at(0),
        last = captured.at(-1);
      if (!first || !last) {
        if (!input.pattern.includes(token)) throw Error("Unknown variadic capture in AST rewrite");
        return "";
      }
      return source.slice(first.range().start.index, last.range().end.index);
    },
  );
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
