// SPDX-License-Identifier: Apache-2.0
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, realpath } from "node:fs/promises";
import path from "node:path";
import * as vscode from "vscode";

export const baseDocuments = new Map<string, string>();

export async function runProcess(
  command: string,
  args: string[],
  cwd: string,
  stdin?: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  if (!command) {
    throw new Error("command cannot be empty");
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false, ...(env ? { env } : {}) });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (data: Buffer) => stdout.push(data));
    child.stderr.on("data", (data: Buffer) => stderr.push(data));
    child.stdin.once("error", reject);
    child.once("error", reject);
    child.once("close", (exitCode) => {
      resolve({
        exitCode: exitCode ?? 1,
        stdout: Buffer.concat(stdout).toString(),
        stderr: Buffer.concat(stderr).toString(),
      });
    });
    child.stdin.end(stdin);
  });
}

// Snapshot verification must not resolve missing objects through a remote
// partial clone or compare against a local replacement for a pinned commit.
export function localGit(args: string[], cwd: string, stdin?: string) {
  return runProcess("git", args, cwd, stdin, {
    ...process.env,
    GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: "",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
  });
}

export function serializeRange(range: vscode.Range): unknown {
  return {
    start: { line: range.start.line, character: range.start.character },
    end: { line: range.end.line, character: range.end.character },
  };
}

export function serializeLocation(location: vscode.Location): unknown {
  return {
    uri: location.uri.toString(),
    range: serializeRange(location.range),
  };
}

export function hoverContent(content: vscode.MarkdownString | vscode.MarkedString): unknown {
  if (typeof content === "string") {
    return content;
  }
  if (content instanceof vscode.MarkdownString) {
    return content.value;
  }
  return String(content.value);
}

export async function runLocalHygiene(
  cwd: string,
  files: string[],
  verify: () => void,
): Promise<{ adapter: "biome" | "none"; fixedFiles: string[] }> {
  verify();
  const existing: string[] = [];
  for (const file of files) {
    const target = path.join(cwd, file);
    try {
      if ((await realpath(target)) !== target) throw new Error("工作樹檔案已變更");
      existing.push(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (!existing.length) return { adapter: "none", fixedFiles: [] };
  const executable = path.join(
    cwd,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "biome.cmd" : "biome",
  );
  try {
    await access(executable);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { adapter: "none", fixedFiles: [] };
  }
  verify();
  const checked = await runProcess(
    executable,
    ["check", "--write", "--no-errors-on-unmatched", ...existing.map((f) => "./" + f)],
    cwd,
  );
  if (checked.exitCode !== 0)
    throw new Error(checked.stderr.trim() || checked.stdout.trim() || "Biome hygiene failed");
  return { adapter: "biome", fixedFiles: existing };
}

export async function showNativeDiff(
  cwd: string,
  files: string[],
  verify: () => void,
): Promise<void> {
  for (const relativePath of files.slice(0, 4)) {
    verify();
    const target = path.join(cwd, relativePath);
    try {
      if ((await realpath(target)) !== target) throw new Error("工作樹檔案已變更");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const previous = await localGit(["show", `HEAD:${relativePath}`], cwd);
    verify();
    const baseUri = vscode.Uri.from({
      scheme: "scrapyard-base",
      path: `/${relativePath}`,
      query: randomUUID(),
    });
    baseDocuments.set(baseUri.path, previous.exitCode === 0 ? previous.stdout : "");
    const currentUri = vscode.Uri.file(path.join(cwd, relativePath));
    await vscode.commands.executeCommand(
      "vscode.diff",
      baseUri,
      currentUri,
      `Scrapyard: ${relativePath}`,
    );
  }
}

export function assertNoSuppression(patch: string): void {
  const forbidden = [
    "@ts-ignore",
    "@ts-nocheck",
    "@ts-expect-error",
    "eslint-disable",
    "biome-ignore",
    "# noqa",
    "# type: ignore",
  ];
  const addedLines = patch
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"));
  const violation = forbidden.find((marker) => addedLines.some((line) => line.includes(marker)));
  if (violation) {
    throw new Error(`new suppression marker ${JSON.stringify(violation)} is blocked`);
  }
}
