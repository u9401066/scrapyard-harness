import { createHash } from "node:crypto";

export type FoldedOutput = {
  stdout: string;
  stderr: string;
  folded: boolean;
  rawCharacters: number;
  rawSha256: string;
};

export function foldOutput(
  stdout: string,
  stderr: string,
  options: {
    exitCode: number | null;
    foldMode: "auto" | "tail" | "raw";
    maxCharacters: number;
  },
): FoldedOutput {
  const raw = `${stdout}\n--- STDERR ---\n${stderr}`;
  const rawCharacters = raw.length;
  const rawSha256 = createHash("sha256").update(raw).digest("hex");
  if (options.foldMode === "raw" || rawCharacters <= options.maxCharacters) {
    return {
      stdout,
      stderr,
      folded: false,
      rawCharacters,
      rawSha256,
    };
  }
  if (options.foldMode === "auto" && options.exitCode === 0) {
    const summary = successSummary(stdout, stderr);
    return {
      stdout: truncate(summary, options.maxCharacters),
      stderr: "",
      folded: true,
      rawCharacters,
      rawSha256,
    };
  }
  const budget = Math.max(500, options.maxCharacters - 120);
  return {
    stdout: tail(stdout, Math.floor(budget * 0.75)),
    stderr: tail(stderr, Math.floor(budget * 0.25)),
    folded: true,
    rawCharacters,
    rawSha256,
  };
}

function successSummary(stdout: string, stderr: string): string {
  const combined = `${stdout}\n${stderr}`;
  const useful = combined
    .split("\n")
    .filter((line) =>
      /test files|tests?\\s+\\d+|passed|found 0|all checks passed|success/i.test(line),
    );
  if (useful.length > 0) {
    return useful.slice(-8).join("\n");
  }
  return `Command succeeded. Output retained in the raw terminal log (${stdout.length} stdout chars, ${stderr.length} stderr chars).`;
}

function tail(value: string, maximum: number): string {
  if (value.length <= maximum) {
    return value;
  }
  return `...[folded ${value.length - maximum} chars]...\n${value.slice(-maximum)}`;
}

function truncate(value: string, maximum: number): string {
  return value.length <= maximum ? value : `${value.slice(0, maximum)}\n...[truncated]`;
}
