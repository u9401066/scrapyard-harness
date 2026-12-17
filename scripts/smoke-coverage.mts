// SPDX-License-Identifier: Apache-2.0
import type { Reporter, TestModule } from "vitest/node";
import { smokeTests } from "./staged.mts";

export default class SmokeCoverage implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]) {
    const remaining = new Set(smokeTests);
    for (const file of modules) {
      const tests = [...file.children.allTests()];
      if (tests.length && tests.every((test) => test.result().state === "passed"))
        remaining.delete(file.relativeModuleId.replaceAll("\\", "/"));
    }
    if (remaining.size) throw new Error("Incomplete smoke suites: " + [...remaining].join(", "));
    console.log("Verified " + smokeTests.length + " required smoke suites.");
  }
}
