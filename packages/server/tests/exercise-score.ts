// SPDX-License-Identifier: Apache-2.0
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { nodeImage } from "../src/environment.js";
import { digest, exercises, gradingFiles, stub, suiteId } from "./exercise-set.js";

const count = z.int().nonnegative();
const exercise = z.enum(exercises.map((e) => e.id));
const lockHash = digest(
  gradingFiles(exercises[0]!, stub(exercises[0]!)).get("package-lock.json")!.toString(),
);
const fixture = {
  exercise,
  suiteId: z.literal(suiteId),
  image: z.literal(nodeImage),
  lockHash: z.literal(lockHash),
};
const control = z.strictObject({
  ...fixture,
  reference: z.literal("passed"),
  starter: z.literal("test"),
});
const graded = z.enum(["passed", "test", "build", "timeout"]);
const trial = z.strictObject({
  ...fixture,
  lockHash: fixture.lockHash.nullable(),
  arm: z.enum(["direct", "agent"]),
  seed: z.union([z.literal(401), z.literal(809)]),
  model: z.literal("Inkling-2-Mini-UD-IQ4_XS.gguf"),
  requests: count.min(1).max(12),
  prompt: count,
  completion: count,
  cached: count,
  truncated: count,
  denied: count,
  unknown: count,
  invalid: count,
  ms: count,
  gradeMs: count,
  calls: z.array(
    z
      .string()
      .regex(/^(?:coder|verifier)\.(?:filesystem\.read_file|tool-error)$|^coder\.apply_patch$/),
  ),
  roles: z.array(z.enum(["direct", "coder", "verifier"])),
  review: z.array(z.boolean()),
  edits: count,
  repairs: count,
  outside: z.boolean(),
  completed: z.boolean(),
  failure: z
    .enum(["blocked", "act", "patch", "timeout", "truncated", "request-or-edit"])
    .nullable(),
  stage: z.union([graded, z.literal("unchanged")]),
  unlanded: graded.nullable(),
  solutionHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  pass: z.boolean(),
});
type Result = z.infer<typeof trial>;
function summarize(rows: Result[]) {
  const total = (metric: (r: Result) => number) => rows.reduce((s, r) => s + metric(r), 0);
  const median = rows.map((r) => r.ms).sort((a, b) => a - b);
  return {
    runs: rows.length,
    passed: total((r) => Number(r.pass)),
    completed: total((r) => Number(r.completed)),
    unchanged: total((r) => Number(r.stage === "unchanged")),
    buildFailed: total((r) => Number(r.stage === "build")),
    testFailed: total((r) => Number(r.stage === "test")),
    reviewed: total((r) => Number(r.review.length > 0)),
    approvedButFailed: total((r) =>
      Number(r.review.at(-1) === true && ["build", "test"].includes(r.stage)),
    ),
    unlandedPassed: total((r) => Number(r.unlanded === "passed")),
    requests: total((r) => r.requests),
    repairs: total((r) => r.repairs),
    invalid: total((r) => r.invalid),
    unknown: total((r) => r.unknown),
    denied: total((r) => r.denied),
    outside: total((r) => Number(r.outside)),
    truncated: total((r) => r.truncated),
    totalMs: total((r) => r.ms),
    medianMs: (median[rows.length / 2 - 1]! + median[rows.length / 2]!) / 2,
    gradeMs: total((r) => r.gradeMs),
  };
}
function parseLines(raw: string) {
  return raw
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
}
export function scoreExercises(controls: string, runs: string) {
  const checks = parseLines(controls).map((x) => control.parse(x));
  if (
    checks.length !== exercises.length ||
    new Set(checks.map((r) => r.exercise)).size !== exercises.length
  )
    throw Error("Incomplete controls");
  const rows = parseLines(runs).map((x) => trial.parse(x));
  const ids = new Set<string>();
  for (const row of rows) {
    const key = [row.exercise, row.seed, row.arm].join("/");
    if (ids.has(key)) throw Error("Duplicate trial " + key);
    ids.add(key);
    const direct = row.arm === "direct";
    if (
      row.roles.length !== row.requests ||
      row.roles.some((r) => direct !== (r === "direct")) ||
      (direct && (row.requests !== 1 || row.calls.length || row.review.length || row.repairs)) ||
      (!direct && row.completed && row.review.at(-1) !== true) ||
      (row.stage === "unchanged") !== (row.solutionHash === null) ||
      (row.stage === "unchanged") !== (row.lockHash === null) ||
      row.completed !== (row.failure === null) ||
      row.pass !== (row.completed && row.stage === "passed" && !row.outside && row.denied === 0)
    )
      throw Error("Inconsistent result " + key);
  }
  if (rows.length !== exercises.length * 4) throw Error("Incomplete pairs");
  const direct = rows.filter((r) => r.arm === "direct");
  const agent = rows.filter((r) => r.arm === "agent");
  const pairs = direct.map((a) => {
    const b = agent.find((r) => r.exercise === a.exercise && r.seed === a.seed)!;
    return {
      exercise: a.exercise,
      seed: a.seed,
      direct: a.pass,
      agent: b.pass,
      directStage: a.stage,
      agentStage: b.stage,
      deltaMs: b.ms - a.ms,
    };
  });
  return {
    direct: summarize(direct),
    agent: summarize(agent),
    both: pairs.filter((p) => p.direct && p.agent).length,
    directOnly: pairs.filter((p) => p.direct && !p.agent).length,
    agentOnly: pairs.filter((p) => !p.direct && p.agent).length,
    neither: pairs.filter((p) => !p.direct && !p.agent).length,
    pairs,
  };
}
export function readExerciseEvidence(id?: string) {
  if (id && !/^exercises-[A-Za-z0-9]{6}$/.test(id))
    throw Error("Expected a local exercises-XXXXXX run ID");
  const dir = id ? join("data", "agent-core-eval", id) : "docs/evidence";
  for (const d of id ? ["data", "data/agent-core-eval", dir] : ["docs", dir]) {
    if (!lstatSync(d).isDirectory()) throw Error("Invalid directory");
  }
  function read(name: string) {
    const file = join(dir, id ? name + ".jsonl" : "exercises-v0.18.0-" + name + ".jsonl");
    const info = lstatSync(file);
    if (!info.isFile() || info.size > 256 * 1024) throw Error("Invalid file");
    return readFileSync(file, "utf8");
  }
  return { controls: read("controls"), runs: read("runs") };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { controls, runs } = readExerciseEvidence(process.argv[2]);
  console.log(JSON.stringify(scoreExercises(controls, runs), null, 2));
}
