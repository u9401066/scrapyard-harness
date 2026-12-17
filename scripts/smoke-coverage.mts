// SPDX-License-Identifier: Apache-2.0
import type { Reporter, TestModule } from "vitest/node";
import { ideFlows } from "../apps/chat-ui/scripts/port-coverage.ts";
import { smokeTests } from "./staged.mts";

export default class SmokeCoverage implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]) {
    const remaining = new Set(smokeTests);
    const ide = new Set(process.env.SCRAPYARD_IDE_FLOWS ? ideFlows : []);
    for (const file of modules) {
      const tests = [...file.children.allTests()];
      for (const test of file.children.allTests("passed")) {
        const id = /^\[([\w.]+)\] /.exec(test.name)?.[1];
        if (id) ide.delete(id);
      }
      if (tests.length && tests.every((test) => test.result().state === "passed"))
        remaining.delete(file.relativeModuleId.replaceAll("\\", "/"));
    }
    if (ide.size) throw new Error("Missing or non-passing IDE flows: " + [...ide].join(", "));
    if (process.env.SCRAPYARD_IDE_FLOWS)
      console.log("Verified " + ideFlows.length + " required IDE flows.");
    if (remaining.size) throw new Error("Incomplete smoke suites: " + [...remaining].join(", "));
    console.log("Verified " + smokeTests.length + " required smoke suites.");
  }
}
