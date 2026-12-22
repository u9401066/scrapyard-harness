import path from "node:path";

// Keep discovery, edits and the checks after a write on the same set of files.
export type ScriptLanguage = "typescript" | "tsx" | "javascript" | "jsx";

const languages = new Map<string, ScriptLanguage>([
  [".ts", "typescript"],
  [".mts", "typescript"],
  [".cts", "typescript"],
  [".tsx", "tsx"],
  [".js", "javascript"],
  [".mjs", "javascript"],
  [".cjs", "javascript"],
  [".jsx", "jsx"],
]);

export function scriptLanguage(file: string): ScriptLanguage | undefined {
  return languages.get(path.extname(file).toLowerCase());
}

export function isScriptFile(file: string): boolean {
  return scriptLanguage(file) !== undefined;
}

export function scriptGlobs(requested?: ScriptLanguage): string[] {
  return [...languages]
    .filter(([, language]) => !requested || requested === language)
    .map(([extension]) => "**/*" + extension);
}
