// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, open, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { nativeInferenceFetch } from "../../src/local-network.js";
import { InferenceBoundaryError, validInferenceModel } from "../../src/model/inference-catalog.js";
import { endpoint } from "./bridge.js";
import { inspectProtocol } from "./probe.js";
import { hash, seeds } from "./score.js";

const effort = z.enum(["omitted", "none"]);
const choice = z.enum(["auto", "required"]);
const condition = z.strictObject({ effort, choice, stream: z.boolean(), seed: z.int() });
type Condition = z.infer<typeof condition>;
const maxBytes = 1048576;
const timeoutMs = 35000;
const maxTokens = 256;
const prompt = "Use the read_file tool to read index.ts now. Do not answer in prose.";

// Pair effort within the same seed, tool choice and response format. Alternate
// the first arm and rotate the block order to spread cold starts across cells.
export function calibrationSchedule(): Condition[] {
  return seeds.flatMap((seed, i) =>
    [0, 1, 2, 3].flatMap((j) => {
      const block = (j + i) % 4;
      const pair = j % 2 ? [...effort.options].reverse() : effort.options;
      return pair.map((value) => ({
        seed,
        effort: value,
        choice: block < 2 ? ("auto" as const) : ("required" as const),
        stream: block % 2 === 1,
      }));
    }),
  );
}
export function calibrationBody(step: Condition, model: string) {
  return {
    model,
    seed: step.seed,
    temperature: 0.15,
    max_tokens: maxTokens,
    messages: [{ role: "user", content: prompt }],
    tools: [
      {
        type: "function",
        function: {
          name: "read_file",
          description: "Read a single workspace file.",
          parameters: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      },
    ],
    tool_choice: step.choice,
    chat_template_kwargs: { enable_thinking: false },
    ...(step.effort === "none" ? { reasoning_effort: "none" } : {}),
    stream: step.stream,
    ...(step.stream ? { stream_options: { include_usage: true } } : {}),
  };
}
const experiment = "scrapyard-calibration-1";
export const calibrationSuite = hash(
  JSON.stringify({
    experiment,
    timeoutMs,
    maxBytes,
    requests: calibrationSchedule().map((step) => calibrationBody(step, "bench")),
  }),
);
const outcome = z.enum([
  "native",
  "xml",
  "invalid",
  "length",
  "malformed",
  "oversize",
  "timeout",
  "http",
  "transport",
  "boundary",
]);
const tokens = z.strictObject({
  prompt: z.int().positive().max(32767),
  completion: z.int().positive().max(maxTokens),
});
const observation = z.strictObject({ outcome, usage: tokens.nullable() });
type Observation = z.infer<typeof observation>;
export const calibrationReceipt = condition
  .extend({
    experiment: z.literal(experiment),
    suite: z.literal(calibrationSuite),
    model: z.string().regex(/^[0-9a-f]{64}$/),
    ms: z.int().nonnegative(),
    ...observation.shape,
  })
  .refine((r) => r.usage === null || ["native", "xml", "invalid", "length"].includes(r.outcome));

export function inspectCalibration(raw: string, stream: boolean): Observation {
  if (Buffer.byteLength(raw) > maxBytes) return { outcome: "oversize", usage: null };
  try {
    const parsed = inspectProtocol(raw, stream);
    const usage = parsed.counted
      ? tokens.parse({ prompt: parsed.prompt, completion: parsed.completion })
      : null;
    const lines = stream
      ? raw
          .split(/\r?\n/)
          .filter((s) => s.startsWith("data:"))
          .map((s) => s.slice(5).trim())
      : [raw];
    if (stream && lines.pop() !== "[DONE]") return { outcome: "malformed", usage: null };
    let finish: string | undefined;
    let callId: string | undefined;
    let invalid = false;
    for (const line of lines) {
      const row = JSON.parse(line);
      const choices = row.choices;
      if (!Array.isArray(choices) || choices.length > 1) invalid = true;
      const first = choices?.[0];
      if (!first) continue;
      if (finish || (first.index !== undefined && first.index !== 0)) invalid = true;
      if (first.finish_reason) finish = first.finish_reason;
      const calls = (stream ? first.delta : first.message)?.tool_calls ?? [];
      if (calls.length > 1) invalid = true;
      for (const call of calls) {
        if (call.type !== undefined && call.type !== "function") invalid = true;
        if (call.id != null) {
          if (
            typeof call.id !== "string" ||
            !call.id ||
            (callId !== undefined && call.id !== callId)
          )
            invalid = true;
          callId = call.id;
        }
      }
    }
    if (parsed.markup) return { outcome: "xml", usage };
    if (finish === "length") return { outcome: "length", usage };
    return { outcome: parsed.nativeTool && !invalid ? "native" : "invalid", usage };
  } catch {
    return { outcome: "malformed", usage: null };
  }
}

async function request(
  base: string,
  model: string,
  step: Condition,
  send: typeof fetch,
): Promise<Observation> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await nativeInferenceFetch(
      `${base}/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(calibrationBody(step, model)),
        signal,
      },
      send,
    );
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return { outcome: "http", usage: null };
    }
    const parts: Uint8Array[] = [];
    let bytes = 0;
    for await (const part of response.body) {
      bytes += part.byteLength;
      if (bytes > maxBytes) return { outcome: "oversize", usage: null };
      parts.push(part);
    }
    return inspectCalibration(Buffer.concat(parts).toString("utf8"), step.stream);
  } catch (error) {
    if (error instanceof InferenceBoundaryError) {
      if (error.phase === "before-send") throw error;
      return { outcome: "boundary", usage: null };
    }
    return { outcome: signal.aborted ? "timeout" : "transport", usage: null };
  }
}

export function calibrationReport(input: unknown[]) {
  const order = calibrationSchedule();
  if (input.length !== order.length) throw Error("Incomplete calibration matrix");
  const rows = input.map((raw, i) => {
    const r = calibrationReceipt.parse(raw);
    const step = order[i];
    if (
      !step ||
      r.seed !== step.seed ||
      r.choice !== step.choice ||
      r.effort !== step.effort ||
      r.stream !== step.stream
    )
      throw Error("Invalid calibration pairing");
    return r;
  });
  if (new Set(rows.map((r) => r.model)).size !== 1) throw Error("Mixed model identities");
  if (rows.some((r) => r.outcome === "boundary")) throw Error("Invalid calibration boundary");
  const ready = (r: Observation) => r.outcome === "native" && r.usage !== null;
  const groups = order.slice(0, 8).map(({ effort, choice, stream }) => {
    const own = rows.filter(
      (r) => r.effort === effort && r.choice === choice && r.stream === stream,
    );
    const control = rows.filter(
      (r) => r.effort === "omitted" && r.choice === choice && r.stream === stream,
    );
    const pairs = own.map((row, i) => {
      const prior = control[i];
      if (!prior || prior.seed !== row.seed) throw Error("Invalid calibration pair");
      return { current: ready(row), prior: ready(prior) };
    });
    const times = own.map((r) => r.ms).sort((a, b) => a - b);
    const measured = own.filter((r) => r.usage !== null).length;
    const count = (name: Observation["outcome"]) => own.filter((r) => r.outcome === name).length;
    const sum = (key: "prompt" | "completion") =>
      measured === own.length ? own.reduce((n, r) => n + (r.usage?.[key] ?? 0), 0) : null;
    return {
      choice,
      effort,
      stream,
      attempts: own.length,
      native: count("native"),
      ready: own.filter(ready).length,
      wins: pairs.filter((p) => p.current && !p.prior).length,
      losses: pairs.filter((p) => !p.current && p.prior).length,
      xml: count("xml"),
      invalid: count("invalid"),
      truncated: count("length"),
      errors: own.filter((r) => !["native", "xml", "invalid", "length"].includes(r.outcome)).length,
      timeouts: count("timeout"),
      measured,
      prompt: sum("prompt"),
      completion: sum("completion"),
      medianMs: times[Math.floor(times.length / 2)],
      p95Ms: times.at(-1),
      totalMs: times.reduce((n, t) => n + t, 0),
    };
  });
  const complete = (e: Condition["effort"]) =>
    groups
      .filter((g) => g.choice === "auto" && g.effort === e)
      .every((g) => g.ready === seeds.length);
  const baseline = groups.filter((g) => g.choice === "auto" && g.effort === "omitted");
  const recurring = seeds.filter((seed) =>
    rows
      .filter((r) => r.seed === seed && r.choice === "auto" && r.effort === "omitted")
      .every((r) => r.outcome === "xml" || r.outcome === "invalid"),
  );
  const recommendation = complete("omitted")
    ? "keep-default"
    : complete("none") &&
        recurring.length >= 2 &&
        baseline.every((g) => g.measured === seeds.length && !g.truncated)
      ? "review-none"
      : "inconclusive";
  return { groups, recommendation };
}

export function showCalibration(input: unknown[]) {
  const { groups, recommendation } = calibrationReport(input);
  console.table(groups);
  console.log("Calibration only, no settings changed", recommendation);
}
export async function* calibrationTrials(base: string, model: string) {
  endpoint(base);
  if (!validInferenceModel(model)) throw Error("Expected exactly one approved model");
  const digest = hash(model);
  for (const step of calibrationSchedule()) {
    // Keep historical latency comparable: time the model POST, not its directory lookup.
    let start = performance.now();
    const result = await request(base, model, step, (url, init) => {
      if (init?.method === "POST") start = performance.now();
      return fetch(url, init);
    });
    yield calibrationReceipt.parse({
      experiment,
      suite: calibrationSuite,
      model: digest,
      ...step,
      ms: Math.round(performance.now() - start),
      ...result,
    });
    if (result.outcome === "boundary") throw Error("Check adapter inference boundary");
  }
}

export async function calibrate(base: string, model: string) {
  const root = "data/agent-core-eval";
  for (const directory of ["data", root]) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if ((await realpath(directory)) !== resolve(directory))
      throw Error("Invalid calibration directory");
  }
  const path = join(await mkdtemp(join(root, "calibration-")), "trials.jsonl");
  const file = await open(path, "wx", 0o600);
  const rows = [];
  try {
    console.log("Local evidence", path);
    for await (const row of calibrationTrials(base, model)) {
      await file.writeFile(`${JSON.stringify(row)}\n`);
      await file.sync();
      rows.push(row);
      console.log(
        rows.length,
        row.seed,
        row.choice,
        row.effort,
        row.stream ? "SSE" : "JSON",
        row.outcome,
      );
    }
    showCalibration(rows);
  } finally {
    await file.close();
  }
}
