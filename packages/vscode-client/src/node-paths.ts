// SPDX-License-Identifier: Apache-2.0
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { portableProjectPath } from "@scrapyard/protocol";
import * as vscode from "vscode";

export const denied = () => new Error("僅允許工作樹內的一般專案檔案。");

export async function verifyRoot(root: string) {
  if (!path.isAbsolute(root) || root === path.parse(root).root || (await realpath(root)) !== root)
    throw denied();
}

// Check each component before reading the next one. A create/delete patch may
// refer to a missing path, but it may never cross a link in the existing prefix.
export async function allowedFile(root: string, name: string, allowMissing = false) {
  if (!portableProjectPath(name)) return false;
  let target = root;
  const parts = name.split("/");
  for (const [index, part] of parts.entries()) {
    target = path.join(target, part);
    try {
      const stat = await lstat(target);
      if (index === parts.length - 1) {
        return stat.isFile() && stat.nlink === 1 && (await realpath(target)) === target;
      }
      if (!stat.isDirectory()) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return allowMissing;
      throw denied();
    }
  }
  return false;
}

export async function allowedUri(root: string, uri: vscode.Uri) {
  if (uri.scheme !== "file" || uri.authority || uri.query || uri.fragment) return false;
  if (!path.isAbsolute(uri.fsPath) || uri.path.split("/").includes("..")) return false;
  const relative = path.relative(root, uri.fsPath).split(path.sep).join("/");
  return allowedFile(root, relative);
}

export async function checkedUri(root: string, input: string) {
  const fileUrl = input.startsWith("file:");
  if (!fileUrl && !portableProjectPath(input)) throw denied();
  const uri = fileUrl ? vscode.Uri.parse(input, true) : vscode.Uri.file(path.join(root, input));
  if (!(await allowedUri(root, uri))) throw denied();
  return uri;
}
