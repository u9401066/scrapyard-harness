// SPDX-License-Identifier: Apache-2.0
import { stripVTControlCharacters } from "node:util";
import type { ToolObservation } from "@scrapyard/kernel";
import type { EventStore } from "../store/event-store.js";
import { projectEvidenceOutput } from "./evidence.js";

export type Reference = { uri: string; chars: number; digest: string } | { unavailable: string };
export type Note = { tool: string; ok: boolean; ref: Reference; finding: string; priority: number };
export type Retain = (observation: ToolObservation) => Reference;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function clip(value: string, size: number) {
  if (value.length <= size) return value;
  const boundary = graphemes.segment(value).containing(size)?.index ?? size;
  return value.slice(0, boundary);
}

// Only fold cosmetic terminal framing. Do not normalize source whitespace,
// numeric output, source locations, tool arguments or typed kernel history.
function cleanLog(text: string): string {
  return stripVTControlCharacters(text)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter(
      (line) =>
        !/^(\s*[-=_─━•*]{10,}\s*|\s*[[({]?(?=[#=█░▓>. -]*[#=█░▓>])[#=█░▓>. -]{10,}[\])}]?\s*\d{1,3}%\s*)$/.test(
          line,
        ),
    )
    .join("\n")
    .replace(/\n{4,}/g, "\n\n");
}
export function cleanObservation(obs: ToolObservation): ToolObservation {
  if (obs.name !== "terminal.exec" || !obs.ok) return obs;
  const original = obs.output;
  if (typeof original === "string") {
    const text = cleanLog(original);
    return text === original ? obs : { ...obs, output: text };
  }
  if (!original || typeof original !== "object" || Array.isArray(original)) return obs;
  const record: Record<string, unknown> = { ...original };
  let changed = false;
  for (const key of ["stdout", "stderr"]) {
    const val = record[key];
    if (typeof val === "string") {
      const cleaned = cleanLog(val);
      if (cleaned !== val) {
        record[key] = cleaned;
        changed = true;
      }
    }
  }
  return changed ? { ...obs, output: record } : obs;
}

const strong =
  /\b(?:must(?:n't)?|never|required|constraint|invariant|decision|preserve|do not|regression|failed|failure|error|expected|actual|todo|blocked)\b|必須|不可|不得|保留|限制|決定|失敗|錯誤|待辦|禁止|驗收/i;
// A colon can introduce a nested diagnostic. Only follow a deeper, nonblank
// continuation and let clip() keep the usable part of an oversized value.
function diagnosticEnd(text: string, lineStart: number, at: number, limit: number) {
  const indentation = (from: number) => {
    let i = from;
    while (i - from < 150 && (text[i] === " " || text[i] === "\t")) i++;
    return i - from;
  };
  let stop = text.indexOf("\n", at);
  let depth = indentation(lineStart);
  while (stop >= 0 && stop < limit && /[:：][ \t]*\r?$/.test(text.slice(at, stop))) {
    const next = stop + 1;
    const indent = indentation(next);
    const first = next + indent;
    if (indent <= depth || first >= limit || first >= text.length || /\s/.test(text[first] ?? ""))
      break;
    depth = indent;
    at = first;
    stop = text.indexOf("\n", first);
  }
  return stop < 0 ? text.length : stop;
}

function finding(text: string) {
  const fragments: string[] = [];
  let end = 0;
  // Keep several separate facts when intervening logs are long. The
  // fragments are contiguous quotations of retained output.
  for (const match of text.matchAll(new RegExp(strong, "gi"))) {
    const at = match.index;
    if (at < end) continue;
    const lineStart = text.lastIndexOf("\n", at) + 1;
    const start = Math.max(lineStart, at - 48, end);
    const stop = diagnosticEnd(text, lineStart, at, start + 150);
    end = Math.min(stop, start + 150);
    fragments.push(clip(text.slice(start, stop), 150).trim());
    if (fragments.length === 3) break;
  }
  return fragments.length
    ? { finding: fragments.join(" … "), priority: 2 }
    : { finding: clip(text, 130).trim(), priority: 1 };
}

export class ObservationMemory {
  private readonly entries = new WeakMap<ToolObservation, Note>();
  constructor(private readonly retain: Retain) {}
  // Build a note incrementally, once per result. A rejected archive never
  // becomes a second data path through summarization.
  note(obs: ToolObservation): Note {
    const found = this.entries.get(obs);
    if (found) return found;
    const ref = this.retain(obs);
    const source = "uri" in ref ? projectEvidenceOutput(obs) : undefined;
    const snippet =
      "uri" in ref
        ? finding(typeof source === "string" ? source : (JSON.stringify(source) ?? ""))
        : obs.ok
          ? { finding: "", priority: 0 }
          : {
              finding: "Failed tool; inspect the current verification state before retrying.",
              priority: 3,
            };
    const note = { tool: obs.name, ok: obs.ok, ref, ...snippet };
    this.entries.set(obs, note);
    return note;
  }

  // Preserve source order in the model's evidence directory. Prioritize
  // constraints over routine results when there is very little space.
  index(entries: ToolObservation[], maxChars: number) {
    const rows = entries.map((obs, index) => ({ index: index + 1, ...this.note(obs) }));
    let left = maxChars;
    const selected = [];
    for (const row of rows.toSorted((a, b) => b.priority - a.priority || b.index - a.index)) {
      const { ref, tool, ok, index, finding } = row;
      const item = {
        index,
        tool,
        ok,
        ...("uri" in ref ? { uri: ref.uri, chars: ref.chars } : { unavailable: ref.unavailable }),
        ...(finding ? { finding } : {}),
      };
      const length = JSON.stringify(item).length;
      if (length <= left) {
        left -= length;
        selected.push(item);
      }
    }
    return {
      sources: selected.sort((a, b) => a.index - b.index),
      omitted: rows.length - selected.length,
      available: rows.filter((row) => "uri" in row.ref).length,
    };
  }

  private readonly cards = new WeakMap<ToolObservation, ToolObservation>();
  card(obs: ToolObservation, minimum: number) {
    if (
      !obs.ok ||
      obs.name !== "filesystem.read_file" ||
      typeof obs.output !== "string" ||
      obs.output.length < minimum ||
      typeof obs.arguments?.path !== "string" ||
      Object.keys(obs.arguments).some((k) => k !== "path") ||
      /^evidence:/i.test(obs.arguments.path)
    )
      return;
    const previous = this.cards.get(obs);
    if (previous) return previous;
    const { ref, finding } = this.note(obs);
    if (!("uri" in ref) || !finding) return;
    const leaf = obs.arguments.path.split(/[\\/]/u).at(-1) ?? "";
    const card = {
      ...obs,
      output: {
        title: /^[\p{L}\p{N}._-]{1,96}$/u.test(leaf) ? leaf : "File",
        brief: finding,
        ...ref,
        recall:
          "Historical excerpt only. Use filesystem.read_file with path=uri and query or offset/limit for exact details. Re-read the current file before editing.",
      },
    };
    this.cards.set(obs, card);
    return card;
  }

  // Reference the original result even for a single oversized tool before
  // the first full context checkpoint. Native call arguments are untouched.
  excerpt(obs: ToolObservation, clean: ToolObservation, brief: boolean): ToolObservation {
    const { ref, finding } = this.note(obs);
    if (brief && "uri" in ref) return { ...clean, output: { ...ref, excerpt: finding } };
    return { ...clean, output: { ...ref, value: clean.output } };
  }
}

export function reasoningNotes(store: EventStore, sessionId: string, agentRunId: string) {
  return store.database
    .prepare(
      "SELECT payload_json FROM events WHERE session_id=? AND agent_run_id=? AND event_type='REASONING_CHECKPOINT' ORDER BY session_seq DESC LIMIT 3",
    )
    .all(sessionId, agentRunId)
    .reverse()
    .map((row) => {
      const data = JSON.parse(String(row.payload_json));
      return {
        hypothesis: clip(String(data.hypothesis ?? ""), 280),
        evidence: clip(JSON.stringify(data.evidence ?? []), 440),
        nextCheck: clip(String(data.nextCheck ?? ""), 280),
        assumptions: clip(JSON.stringify(data.assumptions ?? []), 240),
      };
    });
}
