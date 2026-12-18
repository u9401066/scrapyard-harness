// SPDX-License-Identifier: Apache-2.0
import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import type { Session } from "@scrapyard/protocol";
import { WorkflowConflictError } from "../errors.js";

const identifier = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/;
export const label = (name: string) => (publicId(name) ? name : "(hidden)");
export const visibleServer = (name: string) =>
  name.split("/").length <= 2 && name.split("/").every(publicId);
export function projectRoot(session: Session | undefined, root: string) {
  if (!session || session.executionMode === "CHAT_ONLY") return;
  const dir = session.worktreePath;
  try {
    if (
      dir === path.resolve(root, session.id) &&
      lstatSync(dir).isDirectory() &&
      realpathSync(dir) === path.join(realpathSync(root), session.id)
    )
      return dir;
  } catch {
    throw new WorkflowConflictError("找不到這個對話的隔離工作樹。");
  }
  throw new WorkflowConflictError("對話工作樹不在允許的範圍內。");
}

// Never present an endpoint, absolute file path or key-shaped value as a model.
export const secretLike =
  /(?:^|[._-])(?:sk|pk|rk|gh[pousr]|github[_-]pat|glpat|xox[baprs]|(?:api[_-]?)?key|secret|token|bearer|password|passphrase|credentials?|oauth|auth)(?:$|[._-])|^AKIA|^eyJ|[a-f0-9]{20,}|[a-z0-9]{32,}/i;
const endpointLike =
  /\b(?:localhost|(?:\d+\.){3}\d+|[a-z0-9-]+\.(?:localhost|local|internal|invalid|example|test|com|net|org|io|ai|lan))\b/i;
export function publicId(name: string) {
  return (
    identifier.test(name) &&
    !name.includes("..") &&
    !secretLike.test(name) &&
    !endpointLike.test(name)
  );
}
export function modelLabel(raw: string) {
  const parts = raw.split("/");
  if (parts.length > 4 || !parts.every(publicId)) return null;
  const name = parts.at(-1)!;
  return name.length <= 80 ? name : null;
}
export function publicDescription(text: string) {
  // User-provided metadata can contain host paths, links, settings or token examples.
  if (
    endpointLike.test(text) ||
    text.split(/\s+/).some((s) => secretLike.test(s)) ||
    /[/\\]|\b(?:https?|bearer|token|secret|password|api[_-]?key|authorization|cookie)\b|[\w-]{40,}|[=@]/i.test(
      text,
    )
  )
    return "";
  return text.slice(0, 360);
}
