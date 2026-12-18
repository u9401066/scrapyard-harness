// SPDX-License-Identifier: Apache-2.0
// Original synthetic exercises. Only the specification and stub reach the model.
import { createHash } from "node:crypto";
import type { Snapshot } from "../src/environment.js";

export type Exercise = {
  id: string;
  task: string;
  signature: string;
  reference: string;
  cases: [unknown[], unknown][];
};
export const exercises: Exercise[] = [
  {
    id: "page",
    task: "page 由 1 起算。將 xs 分頁，回傳指定頁，尾頁可不足 size。page、size 必須是正整數，否則回傳空陣列。",
    signature: "xs: number[], page: number, size: number): number[]",
    reference:
      "return Number.isInteger(size)&&Number.isInteger(page)&&size>0&&page>0?xs.slice((page-1)*size,page*size):[];",
    cases: [
      [
        [[2, 3, 4], 1, 2],
        [2, 3],
      ],
      [[[2, 3, 4], 2, 2], [4]],
      [[[1], 3, 1], []],
      [[[1, 2], 0, 1], []],
      [[[1], 1, -1], []],
      [[[1, 2, 3], 1.5, 2], []],
      [[[1, 2, 3], 1, 1.5], []],
      [[[], 1, 1], []],
    ],
  },
  {
    id: "unicode",
    task: "回傳字串中第一個只出現一次的 Unicode 碼點，區分大小寫。若無唯一值回傳 null。",
    signature: "s: string): string | null",
    reference: "const xs=[...s];return xs.find(x=>xs.indexOf(x)===xs.lastIndexOf(x))??null;",
    cases: [
      [["abac"], "b"],
      [[""], null],
      [["人人人人"], null],
      [["🎈😀🎈"], "😀"],
      [["😀😃😀A"], "😃"],
      [["aAbab"], "A"],
      [["x x"], " "],
      [["甲乙甲丙"], "乙"],
    ],
  },
  {
    id: "ranges",
    task: "xs 是起點不大於終點的閉區間。依起點排序並合併重疊或端點相等的區間。整數相差 1 的區間不能合併。",
    signature: "xs: [number, number][]): [number, number][]",
    reference:
      "const out:[number,number][]=[];for(const [a,b] of [...xs].sort((x,y)=>x[0]-y[0])){const last=out.at(-1);if(last&&last[1]>=a)last[1]=Math.max(last[1],b);else out.push([a,b]);}return out;",
    cases: [
      [[[]], []],
      [
        [
          [
            [1, 3],
            [3, 4],
            [5, 5],
          ],
        ],
        [
          [1, 4],
          [5, 5],
        ],
      ],
      [
        [
          [
            [8, 10],
            [1, 9],
            [2, 4],
          ],
        ],
        [[1, 10]],
      ],
      [
        [
          [
            [-2, 1],
            [0, 3],
            [3, 10],
          ],
        ],
        [[-2, 10]],
      ],
      [
        [
          [
            [5, 5],
            [5, 5],
            [2, 3],
          ],
        ],
        [
          [2, 3],
          [5, 5],
        ],
      ],
      [
        [
          [
            [10, 11],
            [2, 3],
          ],
        ],
        [
          [2, 3],
          [10, 11],
        ],
      ],
    ],
  },
  {
    id: "latest",
    task: "輸入是 [鍵,數值] 列。相同鍵只保留最後數值，輸出順序依鍵首次出現排序。鍵可能是空字串、數字字串或 __proto__。",
    signature: "rows: [string, number][]): [string, number][]",
    reference: "return Array.from(new Map(rows));",
    cases: [
      [[[]], []],
      [
        [
          [
            ["x", 1],
            ["y", 2],
            ["x", 3],
          ],
        ],
        [
          ["x", 3],
          ["y", 2],
        ],
      ],
      [
        [
          [
            ["10", 6],
            ["1", 7],
            ["10", 0],
          ],
        ],
        [
          ["10", 0],
          ["1", 7],
        ],
      ],
      [
        [
          [
            ["", 1],
            ["__proto__", 7],
            ["", -2],
          ],
        ],
        [
          ["", -2],
          ["__proto__", 7],
        ],
      ],
      [
        [
          [
            ["a", 1],
            ["A", 2],
          ],
        ],
        [
          ["a", 1],
          ["A", 2],
        ],
      ],
    ],
  },
  {
    id: "retry",
    task: "第 attempt 次重試的延遲為 base 乘 2 的 attempt 次方，最高 cap。attempt 由零起，三個輸入都是非負整數。即使 attempt 很大也須正確，base 為 0 一律回傳 0。",
    signature: "base: number, attempt: number, cap: number): number",
    reference: "return base===0?0:Math.min(cap,base*2**attempt);",
    cases: [
      [[5, 0, 100], 5],
      [[5, 1, 100], 10],
      [[9, 4, 99], 99],
      [[5, 0, 2], 2],
      [[1, 32, 1e10], 4294967296],
      [[1, 4096, 5000], 5000],
      [[0, 4096, 5000], 0],
      [[2, 9, 0], 0],
    ],
  },
  {
    id: "deps",
    task: "deps[i] 是任務 i 的前置編號，可能重複，皆有效。每步從已符合前置且尚未輸出的任務選編號最小者；若有環回傳 null，否則回傳完整順序。",
    signature: "deps: number[][]): number[] | null",
    reference:
      "const order:number[]=[];const seen=new Set<number>();while(order.length<deps.length){const i=deps.findIndex((xs,i)=>!seen.has(i)&&xs.every(x=>seen.has(x)));if(i<0)return null;seen.add(i);order.push(i);}return order;",
    cases: [
      [[[]], []],
      [[[[1], [], []]], [1, 0, 2]],
      [[[[1], [0], []]], null],
      [[[[0]]], null],
      [[[[], [0, 0], [1]]], [0, 1, 2]],
      [[[[3], [0], [], [2], []]], [2, 3, 0, 1, 4]],
      [[[[], [0], [3], [2]]], null],
    ],
  },
];
export const stub = (e: Exercise, solved = false) =>
  "export function solve(" +
  e.signature +
  " {" +
  "\n\t" +
  (solved ? e.reference : 'throw new Error("TODO");') +
  "\n}\n";
export function specification(e: Exercise) {
  return (
    e.task +
    "只實作 solution.ts 的 solve，保留函式簽名，不可修改輸入，使用嚴格 TypeScript、ES2022，不需外部套件。"
  );
}
const pkg = {
  name: "scrapyard-exercise",
  version: "1.0.0",
  private: true,
  devDependencies: { typescript: "5.9.3" },
  scripts: {
    build: "tsc --strict --target es2022 --module commonjs --skipLibCheck solution.ts",
    test: "node assertions.cjs",
  },
};
const lock = JSON.stringify({
  name: pkg.name,
  version: pkg.version,
  lockfileVersion: 3,
  packages: {
    "": { name: pkg.name, version: pkg.version, devDependencies: pkg.devDependencies },
    "node_modules/typescript": {
      version: "5.9.3",
      resolved: "https://registry.npmjs.org/typescript/-/typescript-5.9.3.tgz",
      integrity:
        "sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==",
      dev: true,
      bin: { tsc: "bin/tsc", tsserver: "bin/tsserver" },
    },
  },
});
export function gradingFiles(e: Exercise, source: string): Snapshot {
  const test = [
    "const assert=require('node:assert/strict');",
    "const {solve}=require('./solution.js');",
    "for(const [args,expected] of " + JSON.stringify(e.cases) + "){",
    "const original=structuredClone(args);assert.deepStrictEqual(solve(...args),expected);assert.deepStrictEqual(args,original);}",
  ].join("\n");
  return new Map(
    Object.entries({
      "package.json": JSON.stringify(pkg),
      "package-lock.json": lock,
      "solution.ts": source,
      "assertions.cjs": test,
    }).map(([p, s]) => [p, Buffer.from(s)]),
  );
}
export const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export const suiteId = digest(
  JSON.stringify(
    exercises.map((e) => [
      specification(e),
      [...gradingFiles(e, stub(e))].map(([k, b]) => [k, b.toString()]),
    ]),
  ),
);
