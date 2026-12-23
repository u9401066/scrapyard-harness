// SPDX-License-Identifier: Apache-2.0
// Diagnostic crossover, never counted as another inference. Reuse the exact direct
// answer, script native calls, check the candidate in Docker, then regrade the result.
import { appendFile, lstat, mkdtemp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createUnifiedPatch } from "../src/code-mutate/unified-diff.js";
import { verifyNodeProject } from "../src/environment.js";
import { readExerciseEvidence, scoreExercises } from "./exercise-score.js";
import { digest, exercises, gradingFiles, stub, suiteId } from "./exercise-set.js";
import { attempt } from "./live-exercises.js";

const id = process.argv[2];
if (!id) throw Error("Provide the exercises-XXXXXX run ID");
const { controls, runs } = readExerciseEvidence(id);
scoreExercises(controls, runs);
const dir = join("data", "agent-core-eval", id);
const output = await mkdtemp(join(dir, "replay-"));
console.error(output);
const cacheDir = join(dir, "cache");
if (!(await lstat(cacheDir)).isDirectory()) throw Error("Expected original archive cache");
for (const row of runs
  .trim()
  .split("\n")
  .map((s) => JSON.parse(s))
  .filter((r) => r.arm === "direct")) {
  const e = exercises.find((e) => e.id === row.exercise)!;
  const key = { exercise: e.id, seed: row.seed, suiteId, sourceHash: row.solutionHash };
  const record = (fields: object) =>
    appendFile(join(output, "replay.jsonl"), JSON.stringify({ ...key, ...fields }) + "\n", {
      mode: 0o600,
    });
  if (!row.solutionHash) {
    await record({ stage: "no-answer", pass: false });
    continue;
  }
  const file = join(dir, [e.id, row.seed, "direct"].join("-") + ".txt");
  const info = await lstat(file);
  if (!info.isFile() || info.size > 65536) throw Error("Invalid answer file");
  const code = await readFile(file, "utf8");
  if (digest(code) !== row.solutionHash) throw Error("Answer changed");
  const patch = createUnifiedPatch("a/solution.ts", "b/solution.ts", stub(e), code);
  const grade = (src: string) =>
    verifyNodeProject(async () => gradingFiles(e, src), {
      sha: suiteId,
      downloads: false,
      cacheDir,
    });
  let index = 0;
  let checked: string | undefined;
  const reply = (message: object) =>
    Response.json({ choices: [{ message, finish_reason: "stop" }] });
  const call = (name: string, args: object) =>
    reply({
      tool_calls: [
        {
          id: "step" + index,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    });
  const result = await attempt(
    e,
    "agent",
    row.seed,
    "http://127.0.0.1/v1",
    "replay",
    output,
    (_, source) => grade(source),
    async (_url, init, { role, read }) => {
      if (init.method === "GET") return Response.json({ data: [{ id: "replay" }] });
      if (role === "verifier") {
        const src = await read();
        checked = digest(src) === row.solutionHash ? (await grade(src)).stage : "hash-mismatch";
        return reply({
          content: JSON.stringify({
            type: "final",
            content: "Offline control",
            artifact: { approved: checked === "passed", reason: checked },
          }),
        });
      }
      if (index++ === 0) return call("filesystem__read_file", { path: "solution.ts" });
      if (index === 2) return call("apply_patch", { filePath: "solution.ts", patch });
      return reply({ content: "Submitted recorded answer." });
    },
  );
  const same = result.solutionHash === row.solutionHash;
  const pass = result.pass && same && checked === "passed";
  await record({
    candidate: checked ?? null,
    stage: result.stage,
    same,
    pass,
    outside: result.outside,
    denied: result.denied,
    review: result.review,
    calls: result.calls,
  });
  console.log(e.id, row.seed, checked, result.stage, pass);
}
