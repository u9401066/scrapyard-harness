import path from "node:path";
import type { Session } from "@scrapyard/protocol";
import { PolicyViolationError } from "./errors.js";

const SENSITIVE_NAMES = new Set([".env", ".npmrc", ".pypirc", "credentials.json"]);
const SENSITIVE_DIRECTORIES = new Set([".git", ".ssh", ".aws", ".gnupg"]);

export class ToolPolicy {
  requireApplyPatch(session: Session): void {
    if (session.workflowMode !== "ACT") {
      throw new PolicyViolationError("apply_patch is blocked until the Plan is approved");
    }
    if (!session.plan) {
      throw new PolicyViolationError("apply_patch requires an approved PlanSpec");
    }
    if (session.status !== "RUNNING") {
      throw new PolicyViolationError(
        `apply_patch is blocked while the session is ${session.status}`,
      );
    }
  }

  validatePatch(patch: string): void {
    if (!patch.trim()) {
      throw new PolicyViolationError("patch cannot be empty");
    }
    if (patch.includes("\0")) {
      throw new PolicyViolationError("patch cannot contain NUL bytes");
    }
    if (Buffer.byteLength(patch) > 1_000_000) {
      throw new PolicyViolationError("patch exceeds the 1 MiB limit");
    }
    const paths = pathsFromPatch(patch);
    if (paths.size === 0) {
      throw new PolicyViolationError("patch contains no file paths");
    }
    for (const target of paths) {
      validatePath(target);
    }
  }
}

function pathsFromPatch(patch: string): Set<string> {
  const paths = new Set<string>();
  for (const line of patch.split("\n")) {
    if (line.startsWith("--- ") || line.startsWith("+++ ")) {
      paths.add(line.slice(4).split("\t", 1)[0]?.trim() ?? "");
    } else if (line.startsWith("diff --git ")) {
      for (const target of line.slice("diff --git ".length).split(" ").slice(0, 2)) {
        paths.add(target);
      }
    }
  }
  return paths;
}

function validatePath(rawPath: string): void {
  if (rawPath === "/dev/null" || rawPath === "dev/null") {
    return;
  }
  const target = rawPath.startsWith("a/") || rawPath.startsWith("b/") ? rawPath.slice(2) : rawPath;
  const normalized = path.posix.normalize(target);
  const parts = normalized.split("/");
  if (
    target.startsWith("/") ||
    target.includes("\\") ||
    !target ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    parts.some((part) => part === ".." || part === "")
  ) {
    throw new PolicyViolationError(`patch path is unsafe: ${JSON.stringify(rawPath)}`);
  }
  if (parts.some((part) => SENSITIVE_DIRECTORIES.has(part))) {
    throw new PolicyViolationError(
      `patch targets a protected directory: ${JSON.stringify(rawPath)}`,
    );
  }
  const name = parts.at(-1) ?? "";
  if (SENSITIVE_NAMES.has(name) || name.startsWith(".env.")) {
    throw new PolicyViolationError(`patch targets a sensitive file: ${JSON.stringify(rawPath)}`);
  }
}
