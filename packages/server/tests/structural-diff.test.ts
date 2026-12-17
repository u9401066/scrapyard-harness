import { describe, expect, it } from "vitest";
import { compareFile } from "../src/code-review/structural-diff.js";

describe("StructuralDiffService", () => {
  it("[diff.formatting] ignores formatting-only churn", () => {
    const report = compareFile(
      "src/example.ts",
      `export function value(){return 42;}`,
      `export function value() {
  return 42;
}`,
    );
    expect(report.formattingOnly).toBe(true);
    expect(report.changes).toEqual([]);
  });

  it("[diff.entities] classifies moved functions, renames, and implementation changes", () => {
    const report = compareFile(
      "src/example.ts",
      `export function first() {
  return 1;
}

export function moved() {
  return 42;
}

export class Worker {
  run() {
    return 1;
  }
}
`,
      `export class Worker {
  run() {
    return 2;
  }
}

export function renamedMoved() {
  return 42;
}

export function first() {
  return 1;
}
`,
    );
    expect(report.changes.map((change) => change.kind)).toEqual(
      expect.arrayContaining(["modified", "moved", "renamed"]),
    );
    expect(report.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Worker.run", kind: "modified" }),
        expect.objectContaining({ name: "renamedMoved", kind: "renamed" }),
      ]),
    );
  });
});
