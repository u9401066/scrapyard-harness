// SPDX-License-Identifier: Apache-2.0
// Keep short results byte-for-byte stable. Bound only the display copy.
export function excerpt(text: string, limit: number, offset: number, length: number) {
  if (text.length <= limit) return text;
  const spare = Math.max(0, limit - length);
  const start =
    offset + length <= limit
      ? 0
      : Math.max(0, Math.min(text.length - limit, offset - Math.floor(spare / 3)));
  return text.slice(start, start + limit).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
}

export function hybridExcerpt(text: string, query: string) {
  const limit = 600;
  if (text.length <= limit) return text;
  // The query is data, never an executable regular expression. Fall back to
  // the longest matched term when the index split the phrase into words.
  const terms = [
    query,
    ...(query.match(/[\p{L}\p{N}_]+/gu) ?? []).sort((a, b) => b.length - a.length).slice(0, 8),
  ];
  for (const term of new Set(terms)) {
    if (!term) continue;
    const hit = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu").exec(text);
    if (hit) return excerpt(text, limit, hit.index, hit[0].length);
  }
  return excerpt(text, limit, 0, 0);
}
