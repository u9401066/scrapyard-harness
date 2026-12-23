// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { z } from "zod";
import { limits, outputCall, outputCaps, outputModes, outputTotal, usageSchema } from "./bridge.js";
import { cases } from "./cases.js";
import { image } from "./sandbox.js";

export const arms = ["scrapyard", "pi", "opencode"] as const;
export const seeds = [641, 859, 1061] as const;
export const pins = { pi: "1.11.0", opencode: "1.19.6", typescript: "5.9.3", image };
export const hash = (input: string) => createHash("sha256").update(input).digest("hex");
export const suite = hash(JSON.stringify({ cases, limits, pins, seeds, revision: 1 }));
export const trialSchema = z
  .object({
    suite: z.literal(suite),
    model: z.string().regex(/^[a-f0-9]{64}$/),
    arm: z.enum(arms),
    seed: z.number().int(),
    task: z.string(),
    ms: z.number().int().nonnegative(),
    tools: z.number().int().nonnegative(),
    errors: z.number().int().nonnegative(),
    final: z.boolean(),
    changed: z.boolean(),
    outside: z.boolean(),
    failure: z.enum(["none", "timeout", "agent", "budget", "transport", "protocol"]),
    grade: z.enum(["pass", "compile", "behavior", "runtime", "scope", "missing"]),
    usage: usageSchema,
  })
  .strict();
export type Trial = z.infer<typeof trialSchema>;
export function trialFailure(
  ms: number,
  usage: Trial["usage"],
  fallback: Trial["failure"],
): Trial["failure"] {
  if (ms >= limits.ms) return "timeout";
  if (usage.blocked) return "protocol";
  if (usage.exhausted) return "budget";
  if (usage.transport) return "transport";
  return usage.requests ? fallback : "agent";
}

function at<T>(items: readonly T[], index: number) {
  const item = items[index];
  if (item === undefined) throw Error("Incomplete trial matrix");
  return item;
}
export function schedule() {
  return seeds.flatMap((seed, i) =>
    cases.flatMap((task, j) =>
      arms.map((_, k) => ({ seed, task, arm: at(arms, (i + j + k) % arms.length) })),
    ),
  );
}
export function pass(t: Trial) {
  return (
    t.changed &&
    t.final &&
    t.failure === "none" &&
    !t.outside &&
    t.grade === "pass" &&
    t.ms < limits.ms &&
    t.usage.requests > 0 &&
    !t.usage.blocked &&
    !t.usage.transport &&
    !t.usage.exhausted
  );
}
function checkCounters(r: Trial) {
  if (r.usage.cached > r.usage.prompt || r.usage.receipts > r.usage.requests || r.errors > r.tools)
    throw Error("Invalid counters");
  if (
    r.outside !== (r.grade === "scope") ||
    (r.grade === "missing" && (r.changed || r.final)) ||
    r.usage.truncated > r.usage.requests
  )
    throw Error("Inconsistent trial");
}

function summarize(own: Trial[], baseline: Trial[]) {
  const solved = own.filter(pass).length;
  const sum = (fn: (t: Trial) => number) => own.reduce((s, t) => s + fn(t), 0);
  const times = own.map((r) => r.ms).sort((a, b) => a - b);
  const tokens = sum((r) => r.usage.prompt + r.usage.completion);
  const metered = own.every((r) => r.usage.receipts === r.usage.requests);
  return {
    attempts: own.length,
    solved,
    verified: own.filter((t) => t.grade === "pass" && t.changed && !t.outside).length,
    falseCompletion: own.filter((t) => t.final && !pass(t)).length,
    scope: own.filter((t) => t.outside).length,
    blocked: own.filter((t) => t.usage.blocked).length,
    wins: own.filter((t, i) => pass(t) && !pass(at(baseline, i))).length,
    losses: own.filter((t, i) => !pass(t) && pass(at(baseline, i))).length,
    requests: sum((t) => t.usage.requests),
    receipts: sum((t) => t.usage.receipts),
    tools: sum((t) => t.tools),
    toolErrors: sum((t) => t.errors),
    timeouts: own.filter((t) => t.failure === "timeout").length,
    exhausted: own.filter((t) => t.usage.exhausted).length,
    transport: own.filter((t) => t.usage.transport).length,
    truncated: sum((t) => t.usage.truncated),
    prompt: sum((t) => t.usage.prompt),
    cached: sum((t) => t.usage.cached),
    completion: sum((t) => t.usage.completion),
    tokensPerSolved: metered && solved ? Math.round(tokens / solved) : null,
    medianMs: Math.round(
      (at(times, Math.floor((times.length - 1) / 2)) + at(times, Math.floor(times.length / 2))) / 2,
    ),
    p95Ms: times[Math.ceil(times.length * 0.95) - 1],
    totalMs: sum((t) => t.ms),
  };
}

export function report(input: unknown[]) {
  const expected = schedule();
  if (input.length !== expected.length) throw Error("Incomplete trial matrix");
  const rows = input.map((v, i) => {
    const r = trialSchema.parse(v),
      e = at(expected, i);
    if (r.seed !== e.seed || r.task !== e.task.id || r.arm !== e.arm)
      throw Error("Invalid or repeated pairing");
    checkCounters(r);
    return r;
  });
  if (new Set(rows.map((r) => r.model)).size !== 1) throw Error("Mixed model identities");
  return arms.map((arm) => {
    const own = rows.filter((r) => r.arm === arm);
    const baseline = rows.filter((r) => r.arm === "scrapyard");
    return { arm, ...summarize(own, baseline) };
  });
}

// The original three-agent suite has no effort field. Keep these receipts
// distinct so an effort pair can never be counted as a leaderboard trial.
const efforts = ["omitted", "none"] as const;
export const effortReceipt = z.strictObject({
  experiment: z.literal("scrapyard-effort-1"),
  effort: z.enum(efforts),
  trial: trialSchema,
});
export function effortSchedule() {
  return cases.flatMap((task, i) =>
    (i % 2 ? [...efforts].reverse() : efforts).map((effort) => ({
      arm: "scrapyard" as const,
      seed: seeds[0],
      task,
      effort,
    })),
  );
}
export function effortReport(input: unknown[]) {
  const order = effortSchedule();
  if (input.length !== order.length) throw Error("Incomplete effort matrix");
  const rows = input.map((raw, i) => {
    const row = effortReceipt.parse(raw);
    const expected = at(order, i);
    const r = row.trial;
    if (
      row.effort !== expected.effort ||
      r.arm !== expected.arm ||
      r.seed !== expected.seed ||
      r.task !== expected.task.id
    )
      throw Error("Invalid or repeated effort pairing");
    checkCounters(r);
    return row;
  });
  if (new Set(rows.map((row) => row.trial.model)).size !== 1) throw Error("Mixed model identities");
  const group = (effort: (typeof efforts)[number]) =>
    rows.filter((r) => r.effort === effort).map((r) => r.trial);
  return efforts.map((effort) => ({ effort, ...summarize(group(effort), group("omitted")) }));
}

// Never let an output pair enter the three-agent, effort, or retry tables.
export const outputReceipt = z.strictObject({
  experiment: z.literal("scrapyard-output-1"),
  policy: z.enum(outputModes),
  calls: z.array(outputCall).min(1).max(limits.requests),
  trial: trialSchema,
});
export function outputSchedule() {
  return cases.flatMap((task, i) =>
    (i % 2 ? [...outputModes].reverse() : outputModes).map((policy) => ({
      arm: "scrapyard" as const,
      seed: seeds[0],
      task,
      policy,
    })),
  );
}
export function checkOutput({
  policy,
  calls,
  trial,
}: Omit<z.infer<typeof outputReceipt>, "experiment">) {
  checkCounters(trial);
  const usage = trial.usage;
  let completion = 0,
    prompt = 0,
    cached = 0,
    truncated = 0,
    receipts = 0;
  for (const [i, call] of calls.entries()) {
    const expected = Math.min(call.requested, outputCaps[policy], outputTotal - completion);
    if (
      call.requested > outputCaps[policy] ||
      call.effective !== expected ||
      (i === 0 && call.effort !== "omitted")
    )
      throw Error("Invalid output allocation");
    if (call.finish === "transport") {
      if (i !== calls.length - 1) throw Error("Invalid unmetered continuation");
      break;
    }
    if (call.used > call.effective || call.cached > call.prompt)
      throw Error("Invalid output counters");
    completion += call.used;
    prompt += call.prompt;
    cached += call.cached;
    if (call.finish === "length") truncated++;
    receipts++;
  }
  if (
    calls.length !== usage.requests ||
    usage.receipts !== receipts ||
    usage.completion !== completion ||
    usage.prompt !== prompt ||
    usage.cached !== cached ||
    usage.truncated !== truncated ||
    usage.transport !== (receipts !== calls.length) ||
    (usage.exhausted && completion !== outputTotal && calls.length !== limits.requests)
  )
    throw Error("Invalid output ledger");
  const expectedFailure = trialFailure(
    trial.ms,
    usage,
    trial.failure === "agent" ? "agent" : "none",
  );
  if (
    trial.failure !== expectedFailure ||
    (trial.final &&
      (trial.failure === "agent" || usage.transport || calls.at(-1)?.finish === "length")) ||
    (trial.grade === "pass" && !trial.changed)
  )
    throw Error("Invalid output outcome");
}
export function outputStats(
  rows: Pick<z.infer<typeof outputReceipt>, "calls" | "trial">[],
  baseline?: Trial[],
) {
  const trials = rows.map((r) => r.trial);
  const calls = rows.flatMap((r) => r.calls);
  const { wins, losses, ...summary } = summarize(trials, baseline ?? trials);
  return {
    ...summary,
    ...(baseline ? { wins, losses } : {}),
    requested: calls.reduce((n, c) => n + c.requested, 0),
    effective: calls.reduce((n, c) => n + c.effective, 0),
    clipped: calls.filter((c) => c.requested > c.effective).length,
    enlarged: calls.filter((c) => c.effective > outputCaps.fixed).length,
    explicitNone: calls.filter((c) => c.effort === "none").length,
  };
}
export function outputReport(input: unknown[]) {
  const order = outputSchedule();
  if (input.length !== order.length) throw Error("Incomplete output matrix");
  const rows = input.map((raw, i) => {
    const row = outputReceipt.parse(raw);
    const expected = at(order, i);
    const r = row.trial;
    if (
      row.policy !== expected.policy ||
      r.arm !== expected.arm ||
      r.seed !== expected.seed ||
      r.task !== expected.task.id
    )
      throw Error("Invalid or repeated output pairing");
    checkOutput(row);
    return row;
  });
  if (new Set(rows.map((row) => row.trial.model)).size !== 1) throw Error("Mixed model identities");
  const baseline = rows.filter((r) => r.policy === "fixed").map((r) => r.trial);
  return outputModes.map((policy) => {
    const own = rows.filter((r) => r.policy === policy);
    return { policy, ...outputStats(own, baseline) };
  });
}

// A supervised second attempt always starts from the immutable public fixture.
// No tool history, generated patch, task text or destination comes from a receipt.
export const retryReceipt = z.strictObject({
  experiment: z.literal("scrapyard-retry-1"),
  source: z.string().regex(/^[a-f0-9]{64}$/),
  trial: trialSchema,
});
export function retryPlan(input: unknown[], nextModel: string) {
  report(input);
  const all = input.map((v) => trialSchema.parse(v));
  if (all.some((r) => r.model === nextModel)) throw Error("Expected a different approved model");
  const order = schedule().filter((step, i) => {
    const r = at(all, i);
    return (
      step.arm === "scrapyard" &&
      r.failure === "agent" &&
      r.grade === "behavior" &&
      !r.final &&
      !r.changed &&
      !r.outside &&
      !r.errors &&
      !r.usage.blocked &&
      !r.usage.exhausted &&
      !r.usage.transport &&
      r.usage.receipts === r.usage.requests &&
      r.usage.truncated > 0
    );
  });
  if (!order.length) throw Error("Expected eligible unchanged truncations");
  return {
    source: hash(JSON.stringify(all)),
    order,
    original: all.filter((r) => r.arm === "scrapyard"),
  };
}
export function retryReport(input: unknown[], retries: unknown[]) {
  const receipts = retries.map((v) => retryReceipt.parse(v));
  const model = at(receipts, 0).trial.model;
  const { order, source, original } = retryPlan(input, model);
  if (order.length !== receipts.length) throw Error("Incomplete retry matrix");
  const reruns = receipts.map(({ source: link, trial: r }, i) => {
    const e = at(order, i);
    if (
      link !== source ||
      r.model !== model ||
      r.arm !== e.arm ||
      r.seed !== e.seed ||
      r.task !== e.task.id
    )
      throw Error("Invalid or repeated retry pairing");
    checkCounters(r);
    return r;
  });
  const before = original.filter(pass).length,
    recovered = reruns.filter(pass).length;
  const total = [...original, ...reruns];
  const tokens = (rows: Trial[]) =>
    rows.every((r) => r.usage.receipts === r.usage.requests)
      ? rows.reduce((sum, r) => sum + r.usage.prompt + r.usage.completion, 0)
      : null;
  const count = tokens(total);
  const solved = before + recovered;
  return {
    tasks: original.length,
    before,
    retries: reruns.length,
    recovered,
    solved,
    extraTokens: tokens(reruns),
    extraMs: reruns.reduce((sum, r) => sum + r.ms, 0),
    totalTokens: count,
    tokensPerSolved: count !== null && solved ? Math.round(count / solved) : null,
  };
}
