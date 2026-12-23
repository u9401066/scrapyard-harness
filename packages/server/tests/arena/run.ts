// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, open, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { z } from "zod";
import { bridge, type Effort, endpoint, limits, type OutputMode } from "./bridge.js";
import { calibrate, showCalibration } from "./calibration.js";
import { cases } from "./cases.js";
import { probe } from "./probe.js";
import {
  checkRecoveryAllocation,
  gradeHidden,
  hiddenCases,
  hiddenSuite,
  inklingComparison,
  recoveryReceipt,
  recoveryReport,
  recoverySchedule,
} from "./recovery.js";
import {
  checkRescueModels,
  type RescueArm,
  rescuePlan,
  rescueReceipt,
  rescueReport,
} from "./rescue.js";
import { responsesProbe } from "./responses.js";
import { grade, isolated, submission } from "./sandbox.js";
import {
  effortReceipt,
  effortReport,
  effortSchedule,
  hash,
  outputReceipt,
  outputReport,
  outputSchedule,
  pass,
  pins,
  report,
  retryPlan,
  retryReceipt,
  retryReport,
  schedule,
  suite,
  type Trial,
  trialFailure,
  trialSchema,
} from "./score.js";
import { scrapyard } from "./scrapyard.js";

async function controls(tasks = cases) {
  for (const c of tasks) {
    const [start, answer] = await Promise.all([grade(c, c.files), grade(c, c.control)]);
    if (start !== "behavior" || answer !== "pass") throw Error(`Failed control: ${c.id}`);
  }
  console.log("Positive and negative controls passed", tasks.length);
}
async function checkedTools() {
  const tools = process.env.EVAL_ARENA_TOOLS;
  if (
    !tools ||
    !isAbsolute(tools) ||
    tools !== (await realpath(tools)) ||
    tools.includes(",") ||
    !tools.endsWith("/node_modules") ||
    tools.startsWith(`${resolve()}/`)
  )
    throw Error(
      "Use an isolated, absolute external node_modules directory and explicit EVAL_MODEL",
    );
  for (const [dir, version] of [
    [join(tools, "@earendil-works/pi-coding-agent"), pins.pi],
    [join(tools, "opencode-linux-x64"), pins.opencode],
  ] as const) {
    if (JSON.parse(await readFile(join(dir, "package.json"), "utf8")).version !== version)
      throw Error("Unexpected evaluation dependency");
  }
  return tools;
}

async function live(
  mode: "probe" | "live" | "effort" | "retry" | "output" | "recovery" | "rescue" | "rescue-full",
  prior?: unknown[],
) {
  const paired = mode === "effort";
  const base = endpoint(process.env.EVAL_BASE ?? "");
  const model = process.env.EVAL_MODEL;
  if (!model) throw Error("Expected exactly one approved model");
  if (mode === "probe") return probe(base, model);
  const rescue =
    mode === "rescue" || mode === "rescue-full" ? rescuePlan(mode === "rescue-full") : undefined;
  const backup =
    mode === "rescue"
      ? {
          base: endpoint(process.env.EVAL_RESCUE_BASE ?? ""),
          model: process.env.EVAL_RESCUE_MODEL ?? "",
        }
      : undefined;
  if (rescue) checkRescueModels(rescue, model, backup?.model);
  const retry = mode === "retry" ? retryPlan(prior ?? [], hash(model)) : undefined;
  const tools = mode === "live" ? await checkedTools() : undefined;
  if (
    JSON.parse(await readFile("node_modules/typescript/package.json", "utf8")).version !==
    pins.typescript
  )
    throw Error("Unexpected evaluation dependency");
  const root = "data/agent-core-eval";
  await mkdir(root, { recursive: true });
  const file = join(await mkdtemp(join(root, "arena-")), "trials.jsonl");
  console.log("Local evidence", file);
  const handle = await open(file, "wx", 0o600);
  const trials: unknown[] = [];
  try {
    await controls();
    if (mode === "recovery") await controls(cases.flatMap(hiddenCases));
    await probe(base, model);
    if (backup) await probe(backup.base, backup.model);
    const order: Array<
      ReturnType<typeof schedule>[number] & {
        policy?: OutputMode;
        effort?: Effort;
        variant?: RescueArm;
      }
    > = rescue
      ? rescue.steps
      : mode === "recovery"
        ? recoverySchedule()
        : mode === "output"
          ? outputSchedule()
          : paired
            ? effortSchedule()
            : (retry?.order ?? schedule());
    for (const { seed, task, arm, policy, effort, variant } of order) {
      const { objective, files } = task;
      const route = variant === "glimmer" && backup ? backup : { base, model };
      const proxy = await bridge(
        route.base,
        route.model,
        seed,
        arm !== "scrapyard",
        effort,
        policy,
        Boolean(rescue),
      );
      const start = performance.now();
      const usage = proxy.usage;
      let result: z.infer<typeof submission> | undefined;
      let failure: Trial["failure"] = "none";
      try {
        if (arm === "scrapyard") {
          result = submission.parse(
            await scrapyard({ files, objective }, proxy.base, policy, mode === "recovery"),
          );
        } else {
          if (!tools) throw Error("Expected exactly one local tool installation");
          result = submission.parse(
            await isolated({ arm, objective, files }, limits.ms, { bridge: proxy.dir, tools }),
          );
        }
        if (result.failed) failure = "agent";
      } catch (e) {
        if (!(e instanceof Error) || !["timeout", "execution"].includes(e.message)) throw e;
        failure = e.message === "timeout" ? "timeout" : "agent";
      } finally {
        await proxy.close();
      }
      const ms = Math.round(performance.now() - start);
      failure = trialFailure(ms, usage, failure);
      const trial = trialSchema.parse({
        suite,
        model: hash(route.model),
        task: task.id,
        seed,
        arm,
        ms,
        usage,
        failure,
        changed: Boolean(result && !isDeepStrictEqual(result.files, files)),
        final: result?.final ?? false,
        outside: result?.outside ?? false,
        tools: result?.tools ?? 0,
        errors: result?.errors ?? 0,
        grade: result ? (result.outside ? "scope" : await grade(task, result.files)) : "missing",
      });
      const receipt = rescue
        ? rescueReceipt.parse({ ...rescue.metadata, variant, policy, calls: proxy.calls, trial })
        : mode === "recovery"
          ? recoveryReceipt.parse({
              experiment: "scrapyard-recovery-1",
              policy,
              calls: proxy.calls,
              trial,
              hiddenSuite,
              hidden: await gradeHidden(task, result?.files, trial.outside),
            })
          : policy
            ? outputReceipt.parse({
                experiment: "scrapyard-output-1",
                policy,
                calls: proxy.calls,
                trial,
              })
            : retry
              ? retryReceipt.parse({ experiment: "scrapyard-retry-1", source: retry.source, trial })
              : effort
                ? effortReceipt.parse({ experiment: "scrapyard-effort-1", effort, trial })
                : trial;
      await handle.writeFile(`${JSON.stringify(receipt)}\n`);
      await handle.sync();
      // Keep the rejected attempt, then stop before spending the next case's budget.
      if (mode === "recovery") checkRecoveryAllocation(proxy.calls);
      trials.push(receipt);
      console.log(
        trials.length,
        task.id,
        variant ?? policy ?? effort ?? arm,
        pass(trial) ? "pass" : failure === "none" ? "not-solved" : failure,
        trial.grade,
        ms,
        usage.requests,
      );
      if (usage.blocked || !usage.requests)
        throw Error("Check adapter protocol before running further trials");
    }
    console.table(
      rescue
        ? rescueReport(trials)
        : mode === "recovery"
          ? [recoveryReport(trials)]
          : mode === "output"
            ? outputReport(trials)
            : prior
              ? [retryReport(prior, trials)]
              : paired
                ? effortReport(trials)
                : report(trials),
    );
  } finally {
    await handle.close();
  }
}
async function readReceipts(file: string) {
  if (!file.endsWith(".jsonl") || resolve(file) !== (await realpath(file)))
    throw Error("Invalid evidence path");
  const text = await readFile(file, "utf8");
  return text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);
}
async function main() {
  const [mode, file, ...rest] = process.argv.slice(2);
  if (mode === "--rescue" && file === undefined) return live("rescue");
  if (mode === "--rescue-full" && file === undefined) return live("rescue-full");
  if (mode === "--score-rescue" && file && (rest.length === 0 || rest.length === 4)) {
    if (rest.some((s) => !/^\d+(?:\.\d+)?$/.test(s))) throw Error("Invalid rate");
    console.table(
      rescueReport(await readReceipts(file), rest.length ? rest.map(Number) : undefined),
    );
    return;
  }
  if (mode === "--calibrate" && file === undefined)
    return calibrate(process.env.EVAL_BASE ?? "", process.env.EVAL_MODEL ?? "");
  if (mode === "--score-calibration" && file && !rest.length)
    return showCalibration(await readReceipts(file));
  if (mode === "--recovery" && !file && !rest.length) return live("recovery");
  if (mode === "--score-recovery" && file && !rest.length) {
    const input = await readReceipts(file);
    console.table([recoveryReport(input)]);
    const comparison = inklingComparison(
      input,
      await readFile("docs/evidence/arena-inkling-v0.69.0.jsonl", "utf8"),
    );
    if (comparison) {
      console.log("Same-model Scrapyard comparison with v0.69.0, original checks only");
      console.table(comparison);
    }
    return;
  }
  if (mode === "--score-output" && file && !rest.length) {
    console.table(outputReport(await readReceipts(file)));
    return;
  }
  if (mode === "--output" && !file && !rest.length) return live("output");
  if ((mode === "--score" || mode === "--score-effort") && file && !rest.length) {
    const summarize = mode === "--score" ? report : effortReport;
    const text = await readFile(file, "utf8");
    console.table(
      summarize(
        text
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line)),
      ),
    );
    return;
  }
  if (mode === "--retry-truncations" && file && !rest.length)
    return live("retry", await readReceipts(file));
  if (mode === "--score-retry" && file && rest.length === 1 && rest[0]) {
    console.table([retryReport(await readReceipts(file), await readReceipts(rest[0]))]);
    return;
  }
  if (mode === "--effort" && !file) return live("effort");
  if (mode === "--probe-responses" && !file && process.env.EVAL_MODEL)
    return responsesProbe(process.env.EVAL_BASE ?? "", process.env.EVAL_MODEL);
  if (mode === "--probe-tools" && !file && process.env.EVAL_MODEL)
    return probe(process.env.EVAL_BASE ?? "", process.env.EVAL_MODEL, "tools");
  if (mode === "--probe-router" && !file && process.env.EVAL_MODEL)
    return probe(process.env.EVAL_BASE ?? "", process.env.EVAL_MODEL, "router-chat");
  if (mode === "--controls" && !file) return controls();
  if ((mode === "--live" || mode === "--probe") && !file)
    return live(mode === "--probe" ? "probe" : "live");
  throw Error(
    "Specify --rescue, --rescue-full, --score-rescue <file>, --calibrate, --score-calibration <file>, --controls, --probe, --probe-tools, --probe-router, --probe-responses, --live, --effort, --output, --recovery, --retry-truncations <file>, --score[-effort|-output|-recovery] <file> or --score-retry <original> <retry>",
  );
}
main().catch((error) => {
  console.error(
    "Arena stopped:",
    error instanceof Error &&
      /^(Check adapter|Invalid |Incomplete |Specify |Use an isolated|Unexpected evaluation|Expected exactly|Failed control|Blocked destination|Use a local|Mixed model)/.test(
        error.message,
      )
      ? error.message.slice(0, 110)
      : "setup, execution or evidence validation failed",
  );
  process.exitCode = 1;
});
