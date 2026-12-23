// SPDX-License-Identifier: Apache-2.0
// Identical transcript and independent expected clipboard strings for both real renderers.
export const fencedReply = [
  "不同換行格式的程式碼\r",
  "```ts\r  const a = 1;\r  const b = 2;\r```\r",
  "~~~sh\r\nprintf 'hello'\r\n~~~\r\n",
  "```py\nprint('ok')\n```\n",
  "````txt metadata\r\n<em>原文</em>\r```\n\t縮排\r\n````\r",
  "~~~\r~~~\r",
  "```empty\r\n\r\n```\n",
  "未收尾的區塊\n~~~js\r\nlet x = 1;\r\n  x++;  ",
].join("");

export const fencedExamples = [
  ["ts · 2 行", "  const a = 1;\r  const b = 2;\r"],
  ["sh · 1 行", "printf 'hello'\r\n"],
  ["py · 1 行", "print('ok')\n"],
  ["txt · 3 行", "<em>原文</em>\r```\n\t縮排\r\n"],
  ["程式碼 · 0 行", ""],
  ["empty · 1 行", "\r\n"],
  ["js · 2 行", "let x = 1;\r\n  x++;  "],
] as const;
