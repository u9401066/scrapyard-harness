// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, open, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { z } from "zod";
import { bridge, endpoint, limits } from "./bridge.js";
import { cases } from "./cases.js";
import { probe } from "./probe.js";
import { responsesProbe } from "./responses.js";
import { grade, isolated, submission } from "./sandbox.js";
import {
  effortReceipt,
  effortReport,
  effortSchedule,
  hash,
  pass,
  pins,
  report,
  retryPlan,
  retryReceipt,
  retryReport,
  schedule,
  suite,
  type Trial,
  trialSchema,
} from "./score.js";
import { scrapyard } from "./scrapyard.js";

async function controls() {
  for (const c of cases) {
    const [start, answer] = await Promise.all([grade(c, c.files), grade(c, c.control)]);
    if (start !== "behavior" || answer !== "pass") throw Error(`Failed control: ${c.id}`);
  }
  console.log("Positive and negative controls passed", cases.length);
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

async function live(mode: "probe" | "live" | "effort" | "retry", prior?: unknown[]) {
  const paired = mode === "effort";
  const base = endpoint(process.env.EVAL_BASE ?? "");
  const model = process.env.EVAL_MODEL;
  if (!model) throw Error("Expected exactly one approved model");
  if (mode === "probe") return probe(base, model);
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
    await probe(base, model);
    const order = paired
      ? effortSchedule()
      : (retry?.order ?? schedule()).map((entry) => ({ ...entry, effort: undefined }));
    for (const { seed, task, arm, effort } of order) {
      const { objective, files } = task;
      const proxy = await bridge(base, model, seed, arm !== "scrapyard", effort);
      const start = performance.now();
      const usage = proxy.usage;
      let result: z.infer<typeof submission> | undefined;
      let failure: Trial["failure"] = "none";
      try {
        if (arm === "scrapyard") {
          result = submission.parse(await scrapyard({ files, objective }, proxy.base));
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
      if (ms >= limits.ms) failure = "timeout";
      else if (usage.blocked) failure = "protocol";
      else if (usage.exhausted) failure = "budget";
      else if (usage.transport) failure = "transport";
      else if (!usage.requests) failure = "agent";
      const trial = trialSchema.parse({
        suite,
        model: hash(model),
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
      const receipt = retry
        ? retryReceipt.parse({ experiment: "scrapyard-retry-1", source: retry.source, trial })
        : effort
          ? effortReceipt.parse({ experiment: "scrapyard-effort-1", effort, trial })
          : trial;
      await handle.writeFile(`${JSON.stringify(receipt)}\n`);
      await handle.sync();
      trials.push(receipt);
      console.log(
        trials.length,
        task.id,
        effort ?? arm,
        pass(trial) ? "pass" : failure === "none" ? "not-solved" : failure,
        trial.grade,
        ms,
        usage.requests,
      );
      if (usage.blocked || !usage.requests)
        throw Error("Check adapter protocol before running further trials");
    }
    console.table(
      prior ? [retryReport(prior, trials)] : paired ? effortReport(trials) : report(trials),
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
    "Specify --controls, --probe, --probe-tools, --probe-router, --probe-responses, --live, --effort, --retry-truncations <file>, --score[-effort] <file> or --score-retry <original> <retry>",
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
