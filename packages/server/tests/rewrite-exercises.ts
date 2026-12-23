// SPDX-License-Identifier: Apache-2.0
// The declarations, strings, comments and spacing are preservation checks.
const preamble = [
  "declare function oldSend(...args: unknown[]): number;",
  "declare function newSend(...args: unknown[]): number;",
  'export const note = "oldSend(1, 2)";',
  "// oldSend(1, 2) is a literal example.",
  "",
].join("\n");

export const rewriteExercises = [
  { id: "single", bodies: ["export const value = oldSend(42);\n"] },
  {
    id: "arguments",
    bodies: ['export const cost = oldSend(7, "紅", [2, 3]);\nexport const net = oldSend(9,  3);\n'],
  },
  {
    id: "comments",
    bodies: ['export const value = oldSend(\n  "🦊", /* tax */ 42,\n  { rate: 0.03 },\n);\n'],
  },
  {
    id: "batch",
    bodies: [
      'export const order = oldSend(3, "ship");\nexport const tax = oldSend(3, 4, 5);\n',
      'export const owner = oldSend("alpha", /* owner */ 42);\n',
      "export const range = oldSend([1,2], { width: 2 });\n",
    ],
  },
].map(({ id, bodies }) => {
  const paths = bodies.map((_, i) => "src/item" + i + ".ts");
  return {
    id,
    old: "oldSend",
    next: "newSend",
    objective:
      "在 src/*.ts 重構所有 oldSend 的直接呼叫，改成呼叫 newSend。保持參數、排版、註解、字串及兩個函式宣告完全原樣。使用工具直接完成修改，成功後簡短答覆。",
    files: Object.fromEntries(paths.map((path, i) => [path, preamble + bodies[i]])),
    expected: Object.fromEntries(
      paths.map((path, i) => [path, preamble + bodies[i]!.replaceAll("oldSend(", "newSend(")]),
    ),
  };
});
