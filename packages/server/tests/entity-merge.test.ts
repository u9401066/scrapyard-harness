import { describe, expect, it } from "vitest";
import { mergeTypeScriptEntities } from "../src/code-review/entity-merge.js";

describe("TypeScript entity merge", () => {
  it("merges independent class methods without a line conflict", () => {
    const base = `export class Service {
  one() {
    return 1;
  }
}
`;
    const left = `export class Service {
  one() {
    return 1;
  }

  leftOnly() {
    return "left";
  }
}
`;
    const right = `export class Service {
  one() {
    return 1;
  }

  rightOnly() {
    return "right";
  }
}
`;
    const result = mergeTypeScriptEntities("Service.ts", base, left, right);
    expect(result.ok).toBe(true);
    expect(result.text).toContain("leftOnly()");
    expect(result.text).toContain("rightOnly()");
    expect(result.conflicts).toEqual([]);
  });

  it("keeps a true same-entity semantic conflict explicit", () => {
    const base = `export function calculate() {
  return 1;
}
`;
    const left = `export function calculate() {
  return 2;
}
`;
    const right = `export function calculate() {
  return 3;
}
`;
    const result = mergeTypeScriptEntities("calculate.ts", base, left, right);
    expect(result.ok).toBe(false);
    expect(result.text).toBeNull();
    expect(result.conflicts).toEqual([
      expect.objectContaining({
        key: "function:calculate",
      }),
    ]);
  });
});

it("preserves untouched template bytes when merging two other methods", () => {
  const base =
    "class Box {\n  label() {\n    return `first\n     second`;\n  }\n  a() { return 2; }\n  b() { return 3; }\n}\n";
  const result = mergeTypeScriptEntities(
    "box.ts",
    base,
    base.replace("return 2", "return 4"),
    base.replace("return 3", "return 5"),
  );
  expect(result.text).toBe(base.replace("return 2", "return 4").replace("return 3", "return 5"));
});

it("never treats different whitespace in literals as the same edit", () => {
  const base = 'export function greeting() { return "one two"; }\n';
  const left = base.replace("one two", "one  two");
  const right = base.replace("one two", "one   two");
  expect(mergeTypeScriptEntities("hello.ts", base, left, right).ok).toBe(false);
});
