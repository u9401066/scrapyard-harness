// SPDX-License-Identifier: Apache-2.0
// Textual hints for planning and routing only. Never confer file access.
const named =
  /(?:^|[\s(\x60"'，。])((?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.[a-zA-Z]\w{0,10})(?=$|[\s):，。、,;!?\x60"']|\.(?:\s|$))/gu;

export function namedEditFiles(text: string) {
  return [...text.matchAll(named)].map((match) => match[1]!);
}
