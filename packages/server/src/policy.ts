import path from "node:path";
import type { PermissionAction, PermissionRule, Session } from "@scrapyard/protocol";
import { PolicyViolationError } from "./errors.js";

const SENSITIVE_NAMES = new Set([".env", ".npmrc", ".pypirc", "credentials.json"]);
const SENSITIVE_DIRECTORIES = new Set([".git", ".ssh", ".aws", ".gnupg"]);

const DEFAULT_PERMISSION_RULES: readonly PermissionRule[] = [
  {
    tool: "github.pr_create",
    action: "ask",
    reason: "pushing and creating a PR requires approval",
  },
  { tool: "git.push", action: "ask", reason: "remote git push requires approval" },
  {
    tool: "filesystem.*",
    pattern: "**/.env*",
    action: "deny",
    reason: "sensitive environment file",
  },
  { tool: "filesystem.*", pattern: "**/.git/**", action: "deny", reason: "protected git metadata" },
  { tool: "code_search.*", action: "allow" },
  { tool: "filesystem.read_file", action: "allow" },
  { tool: "filesystem.list_dir", action: "allow" },
  { tool: "git.status", action: "allow" },
  { tool: "git.diff", action: "allow" },
  { tool: "git.log", action: "allow" },
  { tool: "git.show", action: "allow" },
  { tool: "git.blame", action: "allow" },
  { tool: "git.branch_diff", action: "allow" },
  { tool: "apply_patch", action: "allow" },
  { tool: "ast_rewrite", action: "allow" },
  { tool: "terminal.exec", action: "allow" },
];

export type PermissionDecision = {
  action: PermissionAction;
  matchedRule: PermissionRule | null;
};

export class ToolPolicy {
  private readonly rules: PermissionRule[];

  constructor(customRules: readonly PermissionRule[] = []) {
    this.rules = [...customRules, ...DEFAULT_PERMISSION_RULES];
  }

  evaluatePermission(toolName: string, target?: string): PermissionDecision {
    for (const rule of this.rules) {
      if (!matchesWildcard(rule.tool, toolName)) {
        continue;
      }
      if (rule.pattern && (!target || !matchesWildcard(rule.pattern, target))) {
        continue;
      }
      return { action: rule.action, matchedRule: rule };
    }
    return { action: "ask", matchedRule: null };
  }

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

  validateTrialPatch(patch: string) {
    this.validatePatch(patch);
    if (
      /^(?:new file mode 120000|new mode 120000|rename (?:from|to) |copy (?:from|to) |GIT binary patch)/m.test(
        patch,
      )
    )
      throw new PolicyViolationError("Harness² requires ordinary text edits");
    for (const raw of pathsFromPatch(patch)) {
      const name = path.posix.normalize(raw.replace(/^[ab]\//, ""));
      if (
        name
          .split("/")
          .some((part) =>
            ["scrapyard.manifest.yaml", "AGENTS.md", ".scrapyard", ".agents"].includes(part),
          )
      )
        throw new PolicyViolationError("Harness² trials cannot rewrite execution policy");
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

function matchesWildcard(pattern: string, value: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, pattern.includes("/") ? "[^/]*" : ".*")
    .replace(/__DOUBLE_STAR__/g, ".*");
  return new RegExp(`^${escaped}$`).test(value);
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
