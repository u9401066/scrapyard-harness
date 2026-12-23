import { rgPath } from "@vscode/ripgrep";
import { execa } from "execa";
import { excerpt } from "./excerpt.js";
import { searchGlobs } from "./search-scope.js";
import { isSensitiveFile, searchExclusions } from "./workspace.js";

export type TextMatch = {
  file: string;
  line: number;
  column: number;
  text: string;
  scope?: string;
};

export type TextSearchResult = {
  matches: TextMatch[];
  matchCount: number;
  fileCount: number;
  truncated: boolean;
  directoryCounts?: {
    directory: string;
    count: number;
  }[];
};

type RipgrepJsonMessage = {
  type?: string;
  data?: {
    path?: { text?: string };
    lines?: { text?: string };
    line_number?: number;
    submatches?: {
      start?: number;
      match?: { text?: string };
    }[];
  };
};

export async function searchText(
  worktreePath: string,
  query: string,
  options: {
    scope?: string;
    maxResults: number;
    maxCharacters?: number;
  },
): Promise<TextSearchResult> {
  const argv = [
    "--json",
    "--line-number",
    "--column",
    "--color",
    "never",
    "--hidden",
    "--max-count",
    String(Math.max(100, options.maxResults * 8)),
  ];
  if (options.scope) {
    for (const glob of searchGlobs(options.scope)) argv.push("--glob", `/${glob}`);
  }
  // The last matching ripgrep glob wins. Explicit scopes must never undo
  // exclusions, including when the request names a protected file directly.
  for (const pattern of searchExclusions) argv.push("--glob", `!${pattern}`);
  argv.push("--", query, ".");
  const processResult = await execa(rgPath, argv, {
    cwd: worktreePath,
    reject: false,
    stripFinalNewline: false,
    maxBuffer: 2 * 1024 * 1024,
  });
  if (processResult.exitCode !== 0 && processResult.exitCode !== 1) {
    throw new Error(processResult.stderr || `ripgrep exited ${processResult.exitCode}`);
  }

  const matches: TextMatch[] = [];
  const fileCounts = new Map<string, number>();
  for (const line of processResult.stdout.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    let decoded: RipgrepJsonMessage;
    try {
      decoded = JSON.parse(line) as RipgrepJsonMessage;
    } catch {
      continue;
    }
    if (decoded.type !== "match" || !decoded.data?.path?.text) {
      continue;
    }
    const file = decoded.data.path.text.replace(/^\.\//, "");
    if (isSensitiveFile(file)) continue;
    const text = decoded.data.lines?.text?.replace(/\n$/, "") ?? "";
    const submatch = decoded.data.submatches?.[0];
    // rg columns count UTF-8 bytes. JS slices use UTF-16 code units.
    const byteOffset = submatch?.start ?? 0;
    const offset =
      text.length > 500 && byteOffset
        ? Buffer.from(text).subarray(0, byteOffset).toString("utf8").length
        : 0;
    fileCounts.set(file, (fileCounts.get(file) ?? 0) + 1);
    matches.push({
      file,
      line: decoded.data.line_number ?? 1,
      column: (submatch?.start ?? 0) + 1,
      text: excerpt(text, 500, offset, submatch?.match?.text?.length ?? 0),
    });
    if (matches.length >= options.maxResults * 10) {
      break;
    }
  }

  const selected = matches.slice(0, options.maxResults);
  const maxCharacters = options.maxCharacters ?? 4_000;
  const rawCharacters = selected.reduce((total, match) => total + JSON.stringify(match).length, 0);
  if (rawCharacters > maxCharacters) {
    const directories = new Map<string, number>();
    for (const [file, count] of fileCounts) {
      const directory = file.includes("/") ? file.split("/").slice(0, -1).join("/") : ".";
      directories.set(directory, (directories.get(directory) ?? 0) + count);
    }
    return {
      matches: [],
      matchCount: matches.length,
      fileCount: fileCounts.size,
      truncated: true,
      directoryCounts: [...directories]
        .map(([directory, count]) => ({ directory, count }))
        .sort((left, right) => right.count - left.count)
        .slice(0, 30),
    };
  }
  return {
    matches: selected,
    matchCount: matches.length,
    fileCount: fileCounts.size,
    truncated: matches.length < fileCounts.size || matches.length > options.maxResults,
  };
}
