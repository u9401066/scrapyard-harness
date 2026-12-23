// SPDX-License-Identifier: Apache-2.0
// Only the public half of a case is sent to the contenders. Keep the oracle out of both sandboxes.
export type Submission = Record<string, string>;
export type Problem = { objective: string; files: Submission };
export type Case = Problem & {
  id: string;
  checks: [unknown, unknown][];
  control: Submission;
};

function task(
  id: string,
  spec: string,
  signature: string,
  bug: string,
  fix: string,
  checks: Case["checks"],
  helper?: string,
): Case {
  const make = (body: string) =>
    helper
      ? {
          "index.ts":
            'import { transform } from "./helper.js";\n' +
            "export function solve(" +
            signature +
            " {\n  return transform(input);\n}\n",
          "helper.ts": `export function transform(${signature} {\n  ${body}\n}\n${helper}`,
        }
      : { "index.ts": `export function solve(${signature} {\n  ${body}\n}\n` };
  const files: Submission = make(bug);
  return {
    id,
    objective:
      "Fix solve in this TypeScript workspace. " +
      spec +
      " Keep the exported signature and do not mutate the input. Edit only " +
      Object.keys(files).join(", ") +
      ". Use the provided file tools directly. No shell, extra files, dependencies or tests. Finish with a brief summary.",
    files,
    control: make(fix),
    checks,
  };
}

export const cases: Case[] = [
  task(
    "runs",
    "Return the lengths of consecutive equal-value runs, in order.",
    "input: number[]): number[]",
    "return [input.length];",
    "const out: number[] = []; for (const [i,n] of input.entries()) { if (i && input[i-1]===n) out[out.length-1]++; else out.push(1); } return out;",
    [
      [[], []],
      [
        [2, 2, 1, 2],
        [2, 1, 1],
      ],
      [[0, 0, 0], [3]],
      [
        [-1, 0, -1],
        [1, 1, 1],
      ],
    ],
  ),
  task(
    "escapes",
    "Split at commas. A backslash escapes the next character. Keep a trailing backslash literally and preserve empty fields.",
    "input: string): string[]",
    'return input.split(",");',
    'const out = [""]; let esc=false; for (const c of input) { if(esc) { out[out.length-1]+=c; esc=false; } else if(c==="\\\\") esc=true; else if(c===",") out.push(""); else out[out.length-1]+=c; } if(esc) out[out.length-1]+="\\\\"; return out;',
    [
      ["", [""]],
      ["a,,b,", ["a", "", "b", ""]],
      ["a\\,b,c\\", ["a,b", "c\\"]],
      ["\\\\,x", ["\\", "x"]],
      ["\\a", ["a"]],
    ],
  ),
  task(
    "offset",
    "Return each minute offset wrapped into the range 0..1439 (one day).",
    "input: number[]): number[]",
    "return input.map(n => n % 1440);",
    "return input.map(n => ((n % 1440)+1440)%1440);",
    [
      [
        [-1, 0, 1440],
        [1439, 0, 0],
      ],
      [
        [1441, -2881],
        [1, 1439],
      ],
      [[], []],
      [
        [721, 3000],
        [721, 120],
      ],
    ],
  ),
  task(
    "dedent",
    "Remove the minimum common leading space count of non-blank lines. Blank lines become empty. Preserve line breaks and trailing spaces. Input contains no tabs.",
    "input: string): string",
    "return input.trim();",
    'const lines=input.split("\\n"); const n=Math.min(...lines.filter(s=>s.trim()).map(s=>s.length-s.trimStart().length)); return lines.map(s=>s.trim()?s.slice(n):"").join("\\n");',
    [
      ["  a\n    b\n", "a\n  b\n"],
      ["   \n ", "\n"],
      ["a \n  b", "a \n  b"],
      ["\n   a", "\na"],
    ],
  ),
  task(
    "pairs",
    "Count all distinct index pairs i<j whose values sum to zero, including pairs of zeros. Count duplicate values by multiplicity.",
    "input: number[]): number",
    "return input.filter(n => input.includes(-n)).length / 2;",
    "let total=0; const seen=new Map<number,number>(); for(const n of input){ total+=seen.get(-n)??0; seen.set(n,(seen.get(n)??0)+1); } return total;",
    [
      [[1, 1, -1, -1], 4],
      [[0, 0, 0], 3],
      [[1, 2, 3], 0],
      [[0], 0],
      [[], 0],
    ],
  ),
  task(
    "paths",
    "Normalize a slash-separated relative path. Drop empty and dot segments, resolve .. against a preceding normal segment, preserve unmatched .., use . for an empty result.",
    "input: string): string",
    'return input.split("/").filter(Boolean).join("/");',
    'const out:string[]=[];for(const p of input.split("/")){if(!p||p===".")continue;if(p===".."&&out.length&&out.at(-1)!=="..")out.pop();else out.push(p);}return out.join("/")||".";',
    [
      ["a//b/../c", "a/c"],
      ["../../a/..", "../.."],
      ["./", "."],
      ["../x/../../y", "../../y"],
      ["a/b/", "a/b"],
    ],
  ),
  task(
    "ranking",
    "Return dense ranks for each score in ORIGINAL order, largest score 1. Equal scores share rank with no gaps.",
    "input: number[]): number[]",
    "return input.map(n => input.sort((a,b)=>b-a).indexOf(n)+1);",
    "const sorted=Array.from(new Set(input)).sort((a,b)=>b-a);return input.map(n=>sorted.indexOf(n)+1);",
    [
      [
        [8, 9, 9, 7],
        [2, 1, 1, 3],
      ],
      [[], []],
      [
        [3, 3],
        [1, 1],
      ],
      [
        [-3, 1, -2],
        [3, 1, 2],
      ],
    ],
    "\n",
  ),
  task(
    "flags",
    "Keep only the first spelling of each ASCII name, case-insensitive. Preserve order and empty names. Use the existing key function.",
    "input: string[]): string[]",
    "return [...new Set(input)];",
    "const seen=new Set<string>();return input.filter(s=>{const k=key(s); if(seen.has(k))return false;seen.add(k);return true;});",
    [
      [
        ["A", "a", "B"],
        ["A", "B"],
      ],
      [
        ["", "x", ""],
        ["", "x"],
      ],
      [["__proto__", "__PROTO__"], ["__proto__"]],
      [[], []],
    ],
    "function key(name: string) { return name.toLowerCase(); }\n",
  ),
  task(
    "windows",
    "Return all sliding sums of three adjacent values, step one. No partial windows.",
    "input: number[]): number[]",
    "return input.map((_,i) => sum(input.slice(i,i+3)));",
    "return input.slice(2).map((_,i)=>sum(input.slice(i,i+3)));",
    [
      [
        [2, 1, 0, 3],
        [3, 4],
      ],
      [[1, 2], []],
      [[1, -1, 1], [1]],
      [[], []],
    ],
    "function sum(xs: number[]) { return xs.reduce((a,b)=>a+b,0); }\n",
  ),
  task(
    "revision",
    "Pick the last nonempty value for every key before the FIRST equals sign. Ignore lines without =. Return key=value lines in order of first valid occurrence. Empty keys are valid.",
    "input: string[]): string[]",
    'return input.filter(s => s.includes("="));',
    'const m=new Map<string,string>();for(const line of input){const i=line.indexOf("=");if(i>=0&&i+1<line.length)m.set(line.slice(0,i),line.slice(i+1));}return [...m].map(([k,v])=>k+"="+v);',
    [
      [
        ["a=1", "b=2", "a=3"],
        ["a=3", "b=2"],
      ],
      [["bad", "=a", "=b", "a="], ["=b"]],
      [["a=x=y", "a="], ["a=x=y"]],
      [
        ["a=", "b=z", "a=q"],
        ["b=z", "a=q"],
      ],
    ],
    "\n",
  ),
  task(
    "gaps",
    "Return the missing integers strictly between the smallest and largest supplied values, ascending. Inputs are small integers.",
    "input: number[]): number[]",
    "return input.sort((a,b)=>a-b);",
    "const out:number[]=[];const present=new Set(input);for(let n=Math.min(...input)+1;n<Math.max(...input);n++)if(!present.has(n))out.push(n);return out;",
    [
      [[], []],
      [[5], []],
      [
        [4, 0, 0, 2],
        [1, 3],
      ],
      [
        [-2, 1],
        [-1, 0],
      ],
    ],
    "\n",
  ),
  task(
    "brackets",
    "Check proper nesting of (), [] and {} in a string. Ignore all other characters.",
    "input: string): boolean",
    'return input.split("(").length===input.split(")").length;',
    'const stack:string[]=[];for(const c of input){const i="([{".indexOf(c);if(i>=0)stack.push(")]}"[i]);else if(")]}".includes(c)&&stack.pop()!==c)return false;}return !stack.length;',
    [
      ["([)]", false],
      ["][", false],
      ["{x[y]()}", true],
      ["", true],
      ["[[", false],
    ],
    "\n",
  ),
];
