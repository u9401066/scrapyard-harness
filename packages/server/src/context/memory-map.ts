// SPDX-License-Identifier: Apache-2.0
import type { EventRecord, MemoryCard } from "@scrapyard/protocol";
import type { EventStore } from "../store/event-store.js";
import { unsafe } from "./evidence.js";

function clean(event: EventRecord) {
  const p = event.payload;
  if (
    p.failed ||
    p.attachments ||
    p.chatCompaction ||
    (p.presentation && p.presentation !== "chat") ||
    typeof p.content !== "string"
  )
    return;
  const text = p.content.trim();
  if (
    !text ||
    text.startsWith("/") ||
    text.length > 32000 ||
    /<\/?think\b|<\|/iu.test(text) ||
    unsafe(text)
  )
    return;
  return text;
}
function clip(s: string, limit: number) {
  return s.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "");
}
function terms(text: string) {
  const out = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/[\p{Script=Han}]+|[\p{L}\d_]{2,48}/gu)) {
    const word = m[0];
    if (/^\p{Script=Han}/u.test(word)) {
      const chars = Array.from(word);
      if (chars.length === 1) out.add(word);
      for (let i = 1; i < chars.length; i++) out.add(chars[i - 1]! + chars[i]!);
    } else if (
      !/^(the|and|for|was|what|with|from|please|about|this|that|how|where|which|are|you|can|why|use|does|our)$/u.test(
        word,
      )
    )
      out.add(word);
  }
  return out;
}
const field = (s: string) => /^([^:：=\n]{1,30})\s*[:：=]/u.exec(s)?.[1]?.trim().toLowerCase();
const overlap = (a: Set<string>, b: Set<string>) =>
  [...a].reduce((sum, t) => sum + Number(b.has(t)), 0);

// Reconstruct the hierarchy from visible exchanges, never from tool events,
// branch ancestors, failed requests or hidden attachments. No second database.
export function memoryCards(
  store: EventStore,
  id: string,
  before = Number.MAX_SAFE_INTEGER,
  pins: number[] = [],
) {
  const users = new Map<string, { seq: number; text: string }>();
  const cards: MemoryCard[] = [];
  let seq = 0,
    ordinal = 0;
  const last = new Map<string, number>();
  scan: for (;;) {
    const page = store.sessionMessages(id, undefined, seq);
    for (const event of page.messages) {
      if (event.seq >= before) break scan;
      seq = event.seq;
      const key = String(event.payload.messageId ?? "");
      const text = clean(event);
      if (event.payload.role === "user") {
        users.delete(key);
        if (text) users.set(key, { seq, text });
        if (users.size > 128) users.delete(users.keys().next().value!);
        continue;
      }
      if (event.payload.role !== "assistant") continue;
      const question = users.get(key);
      users.delete(key);
      if (!question || !text) continue;
      const card: MemoryCard = {
        group: Math.floor(ordinal++ / 8) + 1,
        question: question.seq,
        answer: event.seq,
        title: clip(question.text, 136),
        brief: clip(text, 240),
      };
      for (const s of [card.title, card.brief]) {
        const k = field(s);
        if (k && !/^(decision|fact|requirement|事實|要求|決定)$/u.test(k)) last.set(k, card.answer);
      }
      cards.push(card);
      if (cards.length > 512 + pins.length) {
        const old = cards.findIndex((c) => !pins.includes(c.answer));
        cards.splice(old, 1);
      }
    }
    if (!page.more || !page.messages.length) break;
  }
  return cards.filter((c) =>
    [c.title, c.brief].every((s) => (last.get(field(s) ?? "") ?? 0) <= c.answer),
  );
}

// Reciprocal rank fusion over title, answer and one bounded shared-term hop.
export function rankCards(cards: MemoryCard[], query: string, pins: number[], links = true) {
  const q = terms(clip(query, 2048));
  const rows = cards.map((c) => ({ c, title: terms(c.title), body: terms(c.brief), score: 0 }));
  const fuse = (key: (r: (typeof rows)[number]) => number, weight: number) => {
    const ranked = rows
      .map((row) => ({ row, hits: key(row) }))
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits || b.row.c.answer - a.row.c.answer);
    for (const [i, { row }] of ranked.entries()) row.score += weight / (21 + i);
    return ranked;
  };
  const seeds = fuse((r) => overlap(q, r.title), 1.5);
  fuse((r) => overlap(q, r.body), 1);
  if (links && seeds.length) {
    const bridge = new Set<string>();
    for (const { row } of seeds.slice(0, 2))
      for (const t of row.body)
        if (
          !q.has(t) &&
          t.length >= 4 &&
          /\p{L}/u.test(t) &&
          rows.filter((r) => r.title.has(t)).length <= 3
        )
          bridge.add(t);
    fuse((r) => overlap(bridge, r.title), 0.7);
  }
  return rows
    .filter((r) => pins.includes(r.c.answer) || r.score > 0)
    .sort(
      (a, b) =>
        Number(pins.includes(b.c.answer)) - Number(pins.includes(a.c.answer)) ||
        b.score - a.score ||
        b.c.answer - a.c.answer,
    )
    .slice(0, 4)
    .map((r) => r.c);
}

// Pick a single title from the same visible cards as normal recall. A common
// word shared by many cards should not displace a rare project or task name.
export function recallFocus(cards: MemoryCard[], query: string) {
  const wanted = terms(clip(query, 2048));
  const counts = new Map<string, number>();
  const rows = cards.map((card) => {
    const matches = [...terms(card.title)].filter((t) => wanted.has(t));
    for (const term of matches) counts.set(term, (counts.get(term) ?? 0) + 1);
    return { card, matches };
  });
  let best: MemoryCard | undefined,
    highest = 0;
  for (const { card, matches } of rows) {
    const score = matches.reduce((n, t) => n + 1 / (counts.get(t) ?? 1), 0);
    if (score > highest || (score > 0 && score === highest && card.answer > (best?.answer ?? 0))) {
      best = card;
      highest = score;
    }
  }
  return best;
}

export function recallText(store: EventStore, id: string, card: MemoryCard) {
  if (card.brief.length < 239) return card.brief;
  const event = store.sessionMessages(id, undefined, card.answer - 1).messages[0];
  if (
    !event ||
    event.sessionId !== id ||
    event.seq !== card.answer ||
    event.payload.role !== "assistant"
  )
    return card.brief;
  const answer = clean(event);
  if (!answer?.startsWith(card.brief)) return card.brief;
  return answer.length <= 448
    ? answer
    : card.brief + " … " + answer.slice(-180).replace(/^[\uDC00-\uDFFF]/, "");
}
