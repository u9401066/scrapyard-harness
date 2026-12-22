// SPDX-License-Identifier: Apache-2.0
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { stripVTControlCharacters } from "node:util";
import type { ToolObservation } from "@scrapyard/kernel";
import type { ToolScope } from "@scrapyard/plugins";
import type { ReadFileInput, ToolGroup } from "@scrapyard/protocol";
import { integrationOptOuts } from "../plugins/integration-access.js";
import type { EventStore } from "../store/event-store.js";
import { withoutSkillHints } from "./skill-context.js";

type Scope = Pick<ToolScope, "sessionId" | "agentRunId" | "role"> &
  Partial<Pick<ToolScope, "groups" | "toolNames">>;
export type EvidenceReference =
  { uri: string; chars: number; digest: string } | { unavailable: string };
const lifetimeMs = 30 * 60_000;
const maxBytes = 128 * 1024;
const sources = new Map<string, ToolGroup>([
  ["filesystem.read_file", "filesystem"],
  ["filesystem.list_dir", "filesystem"],
  ["code_search.read_symbol", "filesystem"],
  ["code_search.symbol_nav", "lsp"],
  ["code_search.repo_map", "search"],
  ["code_search.search", "search"],
  ["search.literal", "search"],
  ["git.status", "git"],
  ["git.diff", "git"],
  ["terminal.exec", "shell"],
]);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

const scheduled = new WeakMap<DatabaseSync, NodeJS.Timeout>();
export function scheduleEvidenceExpiry(db: DatabaseSync) {
  if (scheduled.has(db)) return;
  const next = db.prepare("SELECT min(expires_at) AS due FROM context_evidence").get()?.due;
  if (typeof next !== "number") return;
  const ref = new WeakRef(db);
  const timer = setTimeout(
    () => {
      const current = ref.deref();
      if (!current?.isOpen) return;
      scheduled.delete(current);
      try {
        current.prepare("DELETE FROM context_evidence WHERE expires_at<=?").run(Date.now());
        scheduleEvidenceExpiry(current);
      } catch {
        // The read predicate always denies expired rows, even on a busy database.
        console.warn(
          "Could not purge expired context evidence. Cleanup will retry on next access.",
        );
      }
    },
    Math.max(1, next - Date.now()),
  );
  scheduled.set(db, timer.unref());
}

function identity(store: EventStore, scope: Scope) {
  const run = store.getAgentRun(scope.agentRunId);
  const session = store.getSession(scope.sessionId);
  if (
    run.sessionId !== scope.sessionId ||
    run.role !== scope.role ||
    run.status !== "running" ||
    (run.leaseExpiresAt !== null && run.leaseExpiresAt <= Date.now()) ||
    !run.worktreePath ||
    session.status === "COMPLETED" ||
    session.status === "FAILED"
  )
    return;
  const root = path.dirname(session.worktreePath);
  const owner = run.role === "verifier" ? run.parentRunId : run.id;
  const candidate = path.join(root, session.id + "-candidate-" + owner);
  if (
    path.basename(session.worktreePath) !== session.id ||
    (run.worktreePath !== session.worktreePath && (!owner || run.worktreePath !== candidate))
  )
    return;
  // A directory replaced under the same name must not regain the old capability.
  const stats = lstatSync(run.worktreePath, { bigint: true });
  if (
    !stats.isDirectory() ||
    realpathSync(run.worktreePath) !==
      path.join(realpathSync(root), path.basename(run.worktreePath))
  )
    return;
  return {
    worktree: hash([run.worktreePath, stats.dev, stats.ino, stats.birthtimeNs].join("\0")),
    terminal: session.workflowMode === "ACT" && (run.role === "coder" || run.role === "verifier"),
  };
}

function permitted(store: EventStore, scope: Scope, tool: string, terminal: boolean) {
  const group = sources.get(tool);
  if (
    !group ||
    (scope.groups && (!scope.groups.includes("filesystem") || !scope.groups.includes(group))) ||
    (scope.toolNames &&
      (!scope.toolNames.includes(tool) || !scope.toolNames.includes("filesystem.read_file")))
  )
    return false;
  if (tool === "terminal.exec" && !terminal) return false;
  const owner = tool.startsWith("code_search.")
    ? "scrapyard-code-search"
    : tool === "terminal.exec"
      ? "scrapyard-smart-terminal"
      : null;
  return !owner || !integrationOptOuts(store, scope.sessionId).plugin.has(owner);
}

const protectedPath =
  /(?:^|[\s"'/\\])(?:\.env(?:\.|\b)|\.git(?:\b|config|credentials)|\.ssh\b|\.aws\b|\.gnupg\b|\.npmrc\b|\.pypirc\b|\.netrc\b|credentials?\.\w+|id_(?:rsa|ecdsa|ed25519)\b)|\.(?:pem|pfx|p12|key|kdbx)\b/i;
const credentials =
  /(?:-----BEGIN [\w -]*PRIVATE KEY|\b(?:bearer|basic)\s+\S+|(?:api[-_]?key|password|passwd|passphrase|access[-_]?key|secret|token|authorization|cookie|credentials?)["']?\s*[:=]|\b(?:gh[pousr]_|github_pat_|sk-|glpat-|xox[baprs]-|AKIA|ASIA)[\w-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|https?:\/\/[^\s/]+@|data:[^\s,]*;base64,)/i;
const privateFields =
  /^(?:args?|argv|arguments|command|commandLine|cwd|env|environment|headers|input|instructions|logPath|messages|payload|prompt|query|repoPath|snapshot|systemPrompt|toolArguments|worktreePath|auth(?:orization)?|cookie|credentials?|password|passwd|passphrase|token|api[-_]?key|private[-_]?key|access[-_]?key|secret(?:[-_]?key)?|(?:access|refresh|id)[-_]?token|data)$/i;
export function unsafe(text: string) {
  return (
    protectedPath.test(text) ||
    credentials.test(text) ||
    /(?:--(?:password|token|secret|api[-_]?key)(?:\s|=)|(?:^|[\s"'])(?:prompt|arguments|command|instructions|headers)["']?\s*[:=])/i.test(
      text,
    ) ||
    /(?:^|\n)\s*(?:export\s+)?[A-Z_][A-Z_0-9]*=/.test(text) ||
    /evidence:|file:\/\/|(?:^|[\s"'(])(?:\/(?:home|Users|root|tmp|etc|var|data|repos)\/|[a-z]:[\\/])|(?:system|user)[_ -]?prompt["']?\s*[:=]|<\/?(?:system|instructions|tool_call)>/i.test(
      text,
    ) ||
    /[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(text.replace(/[\t\r\n]/g, ""))
  );
}

// Never serialize an entire observation, tool arguments, command, raw log,
// environment, snapshot or exception. Exclude unsafe outputs as a unit.
function selectFields(observation: ToolObservation) {
  if (!observation.ok || !sources.has(observation.name)) return;
  const args = observation.arguments;
  const value = withoutSkillHints(observation).output;
  for (const source of [args?.path, args?.filePath, args?.scope, args?.cwd])
    if (
      typeof source === "string" &&
      (unsafe(source) || path.isAbsolute(source) || source.split(/[\\/]/).includes(".."))
    )
      return;
  if (observation.name === "terminal.exec") {
    if (!value || typeof value !== "object" || args?.foldMode === "raw") return;
    const { stdout, stderr, exitCode, timedOut } = value as Record<string, unknown>;
    if (
      typeof stdout !== "string" ||
      typeof stderr !== "string" ||
      (!stdout && !stderr) ||
      !(exitCode === null || Number.isInteger(exitCode)) ||
      typeof timedOut !== "boolean"
    )
      return;
    const cleanOut = stripVTControlCharacters(stdout);
    const cleanErr = stripVTControlCharacters(stderr);
    const text = cleanOut + "\n" + cleanErr;
    if (
      /^(?:\s*[>$+]\s|\s*(?:env|printenv|set|export)\b)/m.test(text) ||
      (typeof args?.command === "string" && text.includes(args.command + " ")) ||
      (Array.isArray(args?.args) &&
        args.args.some((arg) => typeof arg === "string" && arg.length > 12 && text.includes(arg)))
    )
      return;
    return { stdout: cleanOut, stderr: cleanErr, exitCode, timedOut };
  }
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (observation.name === "filesystem.read_file" || observation.name === "filesystem.list_dir")
  ) {
    // These two tools echo their input path in the otherwise useful result.
    const { path: source, ...output } = value as Record<string, unknown>;
    if (typeof source === "string" && (unsafe(source) || path.isAbsolute(source))) return;
    return output;
  }
  return value;
}

export function projectEvidenceOutput(observation: ToolObservation): unknown {
  try {
    const restricted = encode(selectFields(observation));
    if (!restricted) return;
    return restricted.encoding === "json" ? JSON.parse(restricted.content) : restricted.content;
  } catch {
    return;
  }
}

function encode(output: unknown) {
  if (!output || (typeof output !== "object" && typeof output !== "string")) return;
  if (typeof output === "string") {
    if (output.length > maxBytes || unsafe(output)) return;
    return { content: output, encoding: "text" };
  }
  const content = JSON.stringify(output, (key, value: unknown) => {
    if (
      privateFields.test(key) ||
      unsafe(key) ||
      (typeof value === "string" && unsafe(value)) ||
      (typeof value === "number" && !Number.isFinite(value)) ||
      typeof value === "undefined"
    )
      throw new Error("Unsafe evidence");
    return value;
  });
  return { content, encoding: "json" };
}

export function retainEvidence(
  store: EventStore,
  scope: Scope,
  observation: ToolObservation,
): EvidenceReference {
  if (!observation.ok || !observation.callId || !sources.has(observation.name))
    return { unavailable: "unsupported-output" };
  if (
    typeof observation.arguments?.path === "string" &&
    /^evidence:/i.test(observation.arguments.path)
  )
    return { unavailable: "evidence-read" };
  try {
    const active = identity(store, scope);
    if (!active || !permitted(store, scope, observation.name, active.terminal))
      return { unavailable: "scope-denied" };
    if (typeof observation.output === "string" && observation.output.length > maxBytes)
      return { unavailable: "size-limit" };
    const output = projectEvidenceOutput(observation);
    if (output === undefined) return { unavailable: "unsafe-output" };
    const encoding = typeof output === "string" ? "text" : "json";
    const content = typeof output === "string" ? output : JSON.stringify(output);
    const bytes = Buffer.byteLength(content);
    if (bytes > maxBytes) return { unavailable: "size-limit" };
    const db = store.database;
    const now = Date.now();
    const call = hash(JSON.stringify([observation.stepIndex, observation.callId]));
    const digest = hash(content);
    db.prepare("DELETE FROM context_evidence WHERE expires_at<=?").run(now);
    // One atomic insert, including quota checks, across concurrent server processes.
    db.prepare(`INSERT INTO context_evidence
      (id,session_id,agent_run_id,role,worktree_hash,call_hash,tool,encoding,digest,content,bytes,expires_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?
      WHERE (SELECT count(*) FROM context_evidence) < 512
      AND (SELECT count(*) < 32 AND coalesce(sum(bytes),0)+?<=1048576 FROM context_evidence WHERE agent_run_id=?)
      AND EXISTS (SELECT 1 FROM agent_runs WHERE id=? AND session_id=? AND status='running')
      ON CONFLICT(agent_run_id,call_hash) DO NOTHING`).run(
      randomBytes(16).toString("hex"),
      scope.sessionId,
      scope.agentRunId,
      scope.role,
      active.worktree,
      call,
      observation.name,
      encoding,
      digest,
      content,
      bytes,
      now + lifetimeMs,
      bytes,
      scope.agentRunId,
      scope.agentRunId,
      scope.sessionId,
    );
    const saved = db
      .prepare(
        `SELECT id,digest,content,tool FROM context_evidence WHERE agent_run_id=? AND call_hash=? AND session_id=? AND role=? AND worktree_hash=?`,
      )
      .get(scope.agentRunId, call, scope.sessionId, scope.role, active.worktree);
    scheduleEvidenceExpiry(db);
    if (!saved) return { unavailable: "capacity" };
    if (saved.digest !== digest || saved.content !== content || saved.tool !== observation.name)
      return { unavailable: "conflict" };
    return { uri: "evidence://" + saved.id, chars: content.length, digest };
  } catch {
    return { unavailable: "storage-or-scope-error" };
  }
}

export function readEvidence(store: EventStore, scope: ToolScope, input: ReadFileInput) {
  const id = /^evidence:\/\/([a-f0-9]{32})$/.exec(input.path)?.[1];
  const denied = () => new Error("Evidence unavailable in this run or worktree");
  const listing = input.path === "evidence://index";
  if ((!id && !listing) || !scope.groups?.includes("filesystem")) throw denied();
  let active: ReturnType<typeof identity>;
  try {
    active = identity(store, scope);
  } catch {
    throw denied();
  }
  if (!active) throw denied();
  // A tight prompt may omit some directory entries. Search the same bounded
  // archive, applying the original tool's permission BEFORE matching text.
  if (listing) {
    if (input.startLine !== undefined || input.endLine !== undefined || input.withLineNumbers)
      throw new Error("Use query and result offset/limit with evidence://index");
    const rows = store.database
      .prepare(`SELECT id,tool,content,digest FROM context_evidence
      WHERE session_id=? AND agent_run_id=? AND role=? AND worktree_hash=? AND expires_at>?
      ORDER BY rowid LIMIT 32`)
      .all(scope.sessionId, scope.agentRunId, scope.role, active.worktree, Date.now());
    const matches = [];
    for (const item of rows) {
      const tool = String(item.tool);
      if (!permitted(store, scope, tool, active.terminal)) continue;
      const text = String(item.content);
      if (hash(text) !== item.digest) throw new Error("Evidence integrity check failed");
      const offset = input.query ? text.indexOf(input.query) : 0;
      if (offset >= 0)
        matches.push({ uri: "evidence://" + String(item.id), tool, chars: text.length, offset });
    }
    const start = input.offset ?? 0;
    const end = start + Math.min(8, input.limit ?? 8);
    return {
      matches: matches.slice(start, end),
      total: matches.length,
      nextOffset: end < matches.length ? end : null,
    };
  }
  if (!id) throw denied();
  const row = store.database
    .prepare(
      `SELECT content,encoding,digest,tool FROM context_evidence WHERE id=? AND session_id=? AND agent_run_id=? AND role=? AND worktree_hash=? AND expires_at>?`,
    )
    .get(id, scope.sessionId, scope.agentRunId, scope.role, active.worktree, Date.now());
  if (!row || !permitted(store, scope, String(row.tool), active.terminal)) throw denied();
  const text = String(row.content);
  if (hash(text) !== row.digest) throw new Error("Evidence integrity check failed");
  if (input.withLineNumbers)
    throw new Error("Evidence reads return raw text and line metadata. Omit withLineNumbers.");
  const lines = text.split("\n");
  const first = input.startLine ?? 1;
  const last = input.endLine ?? lines.length;
  if (first > lines.length || last < first || last > lines.length)
    throw new Error("Evidence line range is outside the retained output");
  const from = first === 1 ? 0 : lines.slice(0, first - 1).join("\n").length + 1;
  const to = last === lines.length ? text.length : lines.slice(0, last).join("\n").length;
  let offset = input.offset ?? from;
  if (offset < from || offset > to)
    throw new Error("Evidence offset is outside the selected range");
  const limit = input.limit ?? 2048;
  if (input.query) {
    const match = text.indexOf(input.query, offset);
    if (match === -1 || match + input.query.length > to)
      return {
        path: input.path,
        digest: row.digest,
        chars: text.length,
        matched: false,
        content: "",
        nextOffset: null,
      };
    offset = match;
  }
  let end = Math.min(offset + limit, to);
  if (/[\uDC00-\uDFFF]/.test(text.charAt(offset)))
    throw new Error("Evidence offset splits a character");
  if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--;
  if (end === offset && end < to) throw new Error("Evidence page too small for the next character");
  const startLine = text.slice(0, offset).split("\n").length;
  const content = text.slice(offset, end);
  return {
    path: input.path,
    digest: row.digest,
    encoding: row.encoding,
    chars: text.length,
    offset,
    ...(input.query ? { matched: true } : {}),
    startLine,
    endLine: startLine + content.split("\n").length - 1,
    totalLines: lines.length,
    content,
    truncated: end < to,
    nextOffset: end < to ? end : null,
  };
}
