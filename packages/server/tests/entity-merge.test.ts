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
