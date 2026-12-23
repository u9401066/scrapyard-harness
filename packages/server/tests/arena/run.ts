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
import { hash, pass, pins, report, schedule, suite, type Trial, trialSchema } from "./score.js";
import { scrapyard } from "./scrapyard.js";

async function controls() {
  for (const c of cases) {
    const [start, answer] = await Promise.all([grade(c, c.files), grade(c, c.control)]);
    if (start !== "behavior" || answer !== "pass") throw Error(`Failed control: ${c.id}`);
  }
  console.log("Positive and negative controls passed", cases.length);
}
async function live(probeOnly: boolean) {
  const base = endpoint(process.env.EVAL_BASE ?? "");
  const model = process.env.EVAL_MODEL;
  if (!model) throw Error("Expected exactly one approved model");
  if (probeOnly) return probe(base, model);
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
    ["node_modules/typescript", pins.typescript],
  ] as const) {
    if (JSON.parse(await readFile(join(dir, "package.json"), "utf8")).version !== version)
      throw Error("Unexpected evaluation dependency");
  }
  const root = "data/agent-core-eval";
  await mkdir(root, { recursive: true });
  const file = join(await mkdtemp(join(root, "arena-")), "trials.jsonl");
  console.log("Local evidence", file);
  const handle = await open(file, "wx", 0o600);
  const trials: Trial[] = [];
  try {
    await controls();
    await probe(base, model);
    for (const { seed, task, arm } of schedule()) {
      const { objective, files } = task;
      const proxy = await bridge(base, model, seed, arm !== "scrapyard");
      const start = performance.now();
      const usage = proxy.usage;
      let result: z.infer<typeof submission> | undefined;
      let failure: Trial["failure"] = "none";
      try {
        result = submission.parse(
          arm === "scrapyard"
            ? await scrapyard({ files, objective }, proxy.base)
            : await isolated({ arm, objective, files }, limits.ms, { bridge: proxy.dir, tools }),
        );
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
      await handle.writeFile(`${JSON.stringify(trial)}\n`);
      await handle.sync();
      trials.push(trial);
      console.log(
        trials.length,
        task.id,
        arm,
        pass(trial) ? "pass" : failure === "none" ? "not-solved" : failure,
        trial.grade,
        ms,
        usage.requests,
      );
      if (usage.blocked || !usage.requests)
        throw Error("Check adapter protocol before running further trials");
    }
    console.table(report(trials));
  } finally {
    await handle.close();
  }
}
async function main() {
  const [mode, file, ...rest] = process.argv.slice(2);
  if (mode === "--score" && file && !rest.length) {
    const text = await readFile(file, "utf8");
    console.table(
      report(
        text
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line)),
      ),
    );
    return;
  }
  if (mode === "--probe-responses" && !file && process.env.EVAL_MODEL)
    return responsesProbe(process.env.EVAL_BASE ?? "", process.env.EVAL_MODEL);
  if (mode === "--controls" && !file) return controls();
  if ((mode === "--live" || mode === "--probe") && !file) return live(mode === "--probe");
  throw Error("Specify --controls, --probe, --probe-responses, --live or --score <trials.jsonl>");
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
