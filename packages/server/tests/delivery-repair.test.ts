// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createUnifiedPatch } from "../src/code-mutate/unified-diff.js";
import { TypeScriptLanguageService } from "../src/code-search/typescript-language-service.js";
import { createServices } from "../src/services.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

const lib =
  "export function amount(n = 1) { return n + 1; }\nexport function quote(n = 1) { return n * 3; }\n";
const prior = 'import { amount } from "./math";\nexport const invoice = amount(3);\n';
const first = prior.replace("amount(3)", "quote(amount(3))");
const expected = first.replace("{ amount }", "{ amount, quote }");

it.each([
  ["fast", "repair"],
  ["thorough", "repair"],
  ["fast", "disabled"],
  ["fast", "forbidden"],
] as const)(
  "checks %s delivery with %s before the verifier and commits only the authorized diff",
  async (profile, mode) => {
    const want = mode === "repair" ? expected : first;
    const fx = await fixtureWorkspace();
    const agent = new FakeAgentModel();
    const fallback = agent.step.bind(agent);
    const verifierInputs: string[] = [];
    let coders = 0;
    agent.step = async (d, turn, tools) => {
      const response = await fallback(d, turn, tools);
      if (d.role === "coder") {
        coders++;
        response.step = {
          type: "final",
          content: "Done",
          artifact: { patch: createUnifiedPatch("a/main.ts", "b/main.ts", prior, first) },
        };
      }
      if (d.role === "verifier") {
        const run = services.store.getAgentRun(turn.agentRunId);
        const text = await readFile(join(run.worktreePath!, "main.ts"), "utf8");
        verifierInputs.push(text);
        response.step = {
          type: "final",
          content: "review",
          artifact: { approved: text === want, reason: "compare approved output" },
        };
      }
      return response;
    };
    const services = createServices(
      {
        ...fx.settings,
        executionProfile: profile,
        maxRepairRounds: 0,
        deliveryImports: mode !== "disabled",
      },
      new FakePlanningModel(),
      agent,
    );
    try {
      await writeFile(join(fx.repoPath, "math.ts"), lib);
      await writeFile(join(fx.repoPath, "main.ts"), prior);
      execFileSync("git", ["add", "."], { cwd: fx.repoPath });
      execFileSync("git", ["commit", "-qm", "fixture"], { cwd: fx.repoPath });
      const { engine } = services;
      const s = await engine.createSession("demo");
      await engine.generatePlan(
        s.id,
        mode === "forbidden"
          ? "Refactor main.ts to use quote from math.ts but never change imports"
          : "Refactor main.ts to use quote from math.ts and fix missing imports",
      );
      await engine.resolveApproval(s.id, true, engine.store.currentPlanSeq(s.id));
      const result = await services.multiAgent.executeReadyTasks(s.id);
      expect(verifierInputs.length).toBeGreaterThan(0);
      expect(verifierInputs.every((t) => t === want)).toBe(true);
      expect(result.completedTaskIds).toHaveLength(1);
      expect(result.repairRounds).toBe(0);
      if (profile === "fast") expect(coders).toBe(1);
      expect(await readFile(join(s.worktreePath, "main.ts"), "utf8")).toBe(want);
      expect(await readFile(join(fx.repoPath, "main.ts"), "utf8")).toBe(prior);
    } finally {
      services.store.close();
      await fx.cleanup();
    }
  },
  35000,
);

it.each(["ts", "js", "tsx", "jsx", "mts", "mjs", "cts", "cjs"])(
  "limits %s delivery to an existing relative import",
  async (ext) => {
    const fx = await fixtureWorkspace();
    try {
      const file = "main." + ext;
      const suffix = /^[cm]/.test(ext) ? "." + ext[0] + "js" : "";
      const existing = prior.replace("./math", "./math" + suffix);
      const change = first.replace("./math", "./math" + suffix);
      await writeFile(join(fx.repoPath, "math." + ext), lib);
      await writeFile(join(fx.repoPath, file), change);
      execFileSync("git", ["add", "."], { cwd: fx.repoPath });
      expect(
        await new TypeScriptLanguageService().deliveryImport(fx.repoPath, file, existing, change),
      ).toBe(expected.replace("./math", "./math" + suffix));
      expect(await readFile(join(fx.repoPath, file), "utf8")).toBe(change);
    } finally {
      await fx.cleanup();
    }
  },
  15000,
);

it("declines ambiguous providers, existing errors, extra errors and changed import statements", async () => {
  const fx = await fixtureWorkspace();
  try {
    const inspect = async (before: string, current: string, duplicate: boolean) => {
      await writeFile(join(fx.repoPath, "math.ts"), lib);
      await writeFile(join(fx.repoPath, "other.ts"), duplicate ? lib : "export {};\n");
      await writeFile(join(fx.repoPath, "main.ts"), current);
      execFileSync("git", ["add", "."], { cwd: fx.repoPath });
      return new TypeScriptLanguageService().deliveryImport(
        fx.repoPath,
        "main.ts",
        before,
        current,
      );
    };
    expect(await inspect(prior, first, true)).toBeUndefined();
    expect(await inspect(prior.replace("amount(3)", "missing()"), first, false)).toBeUndefined();
    expect(await inspect(prior, first + "missing();\n", false)).toBeUndefined();
    expect(await inspect("export const invoice=1;\n", first, false)).toBeUndefined();
    expect(
      await inspect("export const invoice=1;\n", "export const invoice=quote(1);\n", false),
    ).toBeUndefined();
  } finally {
    await fx.cleanup();
  }
}, 25000);
