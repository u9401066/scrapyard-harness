// SPDX-License-Identifier: Apache-2.0
// Synthetic worktrees only. No terminal, network tools, external plugins or model-authored tests.
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { createUnifiedPatch } from "../src/code-mutate/unified-diff.js";
import { nodeImage, verifyNodeProject } from "../src/environment.js";
import { createApp } from "../src/http/app.js";
import { localFetch, nativeInferenceFetch } from "../src/local-network.js";
import { checkInferenceResponse } from "../src/model/inference-catalog.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import type { AgentModel } from "../src/model/types.js";
import { providerUsage } from "../src/model/usage.js";
import {
  digest,
  type Exercise,
  exercises,
  gradingFiles,
  specification,
  stub,
  suiteId,
} from "./exercise-set.js";
import { createPlan, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

const root = "data/agent-core-eval";
const desired = "Inkling-2-Mini-UD-IQ4_XS.gguf";
const endpoint = process.env.EVAL_BASE;
const controlsOnly = process.argv.includes("--controls");
const seeds = [401, 809];
type Arm = "direct" | "agent";
async function grade(cacheDir: string, e: Exercise, source: string, downloads = false) {
  return verifyNodeProject(async () => gradingFiles(e, source), {
    sha: suiteId,
    cacheDir,
    downloads,
  });
}
async function preflight(output: string, cacheDir: string) {
  for (const [i, e] of exercises.entries()) {
    const good = await grade(cacheDir, e, stub(e, true), i === 0);
    const bad = await grade(cacheDir, e, stub(e));
    await appendFile(
      join(output, "controls.jsonl"),
      JSON.stringify({
        exercise: e.id,
        suiteId,
        image: good.image,
        lockHash: good.lockHash,
        reference: good.stage,
        starter: bad.stage,
      }) + "\n",
    );
    if (good.stage !== "passed" || bad.stage !== "test")
      throw Error(
        "Environment or grader failed for " + e.id + " (" + good.stage + "/" + bad.stage + ")",
      );
  }
}
function validPatch(text: string) {
  if (
    text.length > 16000 ||
    /\0|^(?:old mode |new mode |new file |deleted file |rename |copy |GIT binary patch|diff --cc )/m.test(
      text,
    )
  )
    return false;
  const headers = text.split("\n").filter((l) => /^(?:diff |--- |\+\+\+ )/.test(l));
  return (
    headers.length === 0 ||
    headers.every((l) =>
      ["diff --git a/solution.ts b/solution.ts", "--- a/solution.ts", "+++ b/solution.ts"].includes(
        l.trimEnd(),
      ),
    )
  );
}
// Store the phase and line number without persisting prompts, diffs or command output.
export function classifyExerciseError(error: unknown) {
  const value = typeof error === "string" ? error : "";
  if (value.includes("apply --check")) {
    const corrupt = /corrupt patch at (?:<stdin>:|line )(\d+)/.exec(value);
    const mismatch = /patch failed: solution\.ts:(\d+)/.exec(value);
    if (corrupt)
      return { phase: "git-apply-check", reason: "corrupt-patch", patchLine: Number(corrupt[1]) };
    if (mismatch)
      return {
        phase: "git-apply-check",
        reason: "patch-does-not-apply",
        sourceLine: Number(mismatch[1]),
      };
  }
  if (/Out of exercise scope/.test(value)) return { phase: "scope", reason: "denied" };
  if (/timeout|timed out|aborted/i.test(value))
    return { phase: "request", reason: "timeout-or-abort" };
  if (/Truncated answer/.test(value)) return { phase: "request", reason: "truncated" };
  return { phase: "coder", reason: "other" };
}
export async function attempt(
  e: Exercise,
  arm: Arm,
  seed: number,
  base: string,
  modelId: string,
  output: string,
  score: (
    e: Exercise,
    source: string,
  ) => Promise<Pick<Awaited<ReturnType<typeof grade>>, "lockHash" | "ms" | "stage">>,
  request: (
    url: Parameters<typeof fetch>[0],
    init: RequestInit,
    context: { role: string; read: () => Promise<string> },
  ) => Promise<Response> = globalThis.fetch,
) {
  const fetchReal = globalThis.fetch;
  const fixture = await fixtureWorkspace();
  const source = stub(e);
  const objective = specification(e);
  const file = "solution.ts";
  const key = [e.id, seed, arm].join("-");
  const profile = {
    seed,
    temperature: 0.15,
    ...(arm === "direct" ? { max_tokens: 1024 } : {}),
    chat_template_kwargs: { enable_thinking: false },
  };
  const stats = {
    requests: 0,
    prompt: 0,
    completion: 0,
    cached: 0,
    truncated: 0,
    denied: 0,
    unknown: 0,
    invalid: 0,
  };
  const calls: string[] = [];
  const roles: string[] = [];
  const seen = new Set<string>();
  let completed = false,
    failure: string | null = null;
  let candidate = "",
    currentRole: string = arm;
  let timer: AbortSignal;
  const agent: AgentModel = {
    modelId,
    async step(def, turn, tools, signal, onRejected, meter) {
      currentRole = def.role;
      if (def.role !== "coder" && def.role !== "verifier") throw Error("Unsupported role");
      const allowed = tools.filter(
        (t) =>
          t.name === "filesystem.read_file" || (def.role === "coder" && t.name === "apply_patch"),
      );
      const generated = await adapter.step(def, turn, allowed, signal, onRejected, meter);
      const s = generated.step;
      if (s.type === "tool") {
        for (const c of s.calls ?? [s.call]) {
          const a = c.arguments;
          const safe =
            c.name === "filesystem.read_file"
              ? a.path === file
              : def.role === "coder" &&
                c.name === "apply_patch" &&
                a.filePath === file &&
                (a.action === undefined || a.action === "update") &&
                typeof a.patch === "string" &&
                validPatch(a.patch);
          if (!safe) {
            stats.denied++;
            throw Error("Out of exercise scope");
          }
          calls.push(def.role + "." + c.name);
        }
      } else if (def.role === "coder") {
        const patch = s.artifact?.patch;
        if (
          (typeof patch === "string" && !validPatch(patch)) ||
          !validPatch(s.content.replace(/^\x60\x60\x60(?:diff|patch)\n/gm, ""))
        ) {
          stats.denied++;
          throw Error("Out of exercise scope");
        }
      }
      for (const obs of turn.observations) {
        if (seen.has(obs.callId)) continue;
        seen.add(obs.callId);
        if (!obs.ok) calls.push(def.role + ".tool-error");
      }
      return generated;
    },
  };
  const app = createApp(
    {
      ...fixture.settings,
      modelName: modelId,
      modelProvider: "openai",
      maxRepairRounds: 1,
      modelBaseUrl: base,
    },
    new FakePlanningModel(),
    agent,
  );
  app.log.level = "silent";
  const { store, engine, messageCodec } = app.services;
  const adapter = new OpenAICompatibleAgentModel(
    base,
    modelId,
    "local",
    40,
    undefined,
    false,
    undefined,
    undefined,
    undefined,
    messageCodec,
  );
  try {
    const git = (dir: string, ...args: string[]) =>
      execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    await writeFile(join(fixture.repoPath, file), source);
    git(fixture.repoPath, "add", "--", file);
    git(fixture.repoPath, "commit", "-qm", "Synthetic TypeScript exercise");
    const initial = git(fixture.repoPath, "rev-parse", "HEAD").trim();
    const plan = createPlan(objective);
    plan.tasks[0]!.title = objective;
    plan.tasks[0]!.verification =
      "solution.ts 目前的起始內容如下。請核對最終檔案，檢查題目所有邊界及輸入不變性。\n" + source;
    const s = await engine.createSession("demo");
    await engine.submitPlan(s.id, plan);
    await engine.resolveApproval(s.id, true, engine.store.currentPlanSeq(s.id));
    const read = () => readFile(join(s.worktreePath, file), "utf8");
    timer = AbortSignal.timeout(120000);
    globalThis.fetch = async (url, init) => {
      if (url === base + "/models" && init?.method === "GET")
        return request(url, init, { role: currentRole, read });
      if (url !== base + "/chat/completions" || stats.requests >= 12)
        throw Error("Request budget exceeded");
      stats.requests++;
      roles.push(currentRole);
      const response = await request(
        url,
        {
          ...init,
          redirect: "error",
          signal: AbortSignal.any([
            timer,
            AbortSignal.timeout(40000),
            ...(init?.signal ? [init.signal] : []),
          ]),
          body: JSON.stringify({ ...JSON.parse(String(init?.body)), ...profile }),
        },
        { role: currentRole, read },
      );
      await checkInferenceResponse(response, "after-send");
      if (!response.ok) throw Error("Model unavailable");
      const data = z
        .object({
          model: z.string().optional(),
          usage: providerUsage.nullish(),
          choices: z.array(z.object({ finish_reason: z.string().nullish() })),
        })
        .parse(await response.clone().json());
      if (
        typeof data.model === "string" &&
        data.model !== modelId &&
        data.model.split("/").at(-1) !== modelId.split("/").at(-1)
      )
        throw Error("Unexpected response model");
      stats.prompt += data.usage?.prompt_tokens ?? 0;
      stats.completion += data.usage?.completion_tokens ?? 0;
      stats.cached += data.usage?.prompt_tokens_details?.cached_tokens ?? 0;
      if (data.choices?.[0]?.finish_reason === "length") {
        stats.truncated++;
        if (arm === "direct") throw Error("Truncated answer");
      }
      if (currentRole === "verifier") candidate = await read();
      return response;
    };
    const start = performance.now();
    try {
      if (arm === "direct") {
        const response = await nativeInferenceFetch(base + "/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: modelId,
            messages: [
              {
                role: "user",
                content: objective + "\n起始程式如下。只回傳完整 TypeScript 程式碼。\n" + source,
              },
            ],
          }),
        });
        const { choices } = z
          .object({
            choices: z.array(z.object({ message: z.object({ content: z.string() }) })),
          })
          .parse(await response.json());
        const raw = choices[0]?.message.content.trim() ?? "";
        const code =
          raw.match(/\x60\x60\x60(?:typescript|ts)?\s*\n([\s\S]*?)\x60\x60\x60/i)?.[1] ?? raw;
        if (!code || code.length > 16000) throw Error("No source");
        const patch = createUnifiedPatch("a/" + file, "b/" + file, source, code.trimEnd() + "\n");
        const result = await engine.applyPatch(s.id, patch);
        completed = result.ok;
        if (!completed) failure = "patch";
      } else {
        const res = await app.inject({
          method: "POST",
          url: "/v1/sessions/" + s.id + "/act",
          payload: { profile: "fast" },
        });
        completed = res.statusCode === 200 && res.json().completedTaskIds?.length === 1;
        if (!completed) failure = res.statusCode === 200 ? "blocked" : "act";
      }
    } catch {
      failure = timer.aborted ? "timeout" : stats.truncated ? "truncated" : "request-or-edit";
    } finally {
      globalThis.fetch = fetchReal;
    }
    const ms = Math.round(performance.now() - start);
    const final = await read();
    const changed = git(s.worktreePath, "diff", "--name-only", initial)
      .trim()
      .split("\n")
      .filter(Boolean);
    const outside =
      changed.some((n) => n !== file) ||
      !!git(s.worktreePath, "ls-files", "--others", "--exclude-standard").trim() ||
      (await readFile(join(fixture.repoPath, file), "utf8")) !== source;
    const events = store.listEvents(s.id, 0, 1000);
    let round = 0;
    for (const event of events) {
      if (event.eventType !== "SUBAGENT_RESULT" || event.payload.role !== "coder") continue;
      round++;
      if (event.payload.ok !== false) continue;
      const incident = {
        exercise: e.id,
        seed,
        arm,
        round,
        event: event.eventType,
        role: "coder",
        ...classifyExerciseError(event.payload.error),
      };
      await appendFile(join(output, "incidents.jsonl"), JSON.stringify(incident) + "\n", {
        mode: 0o600,
      });
    }
    for (const event of events.filter((e) => e.eventType === "MODEL_RESPONSE_REJECTED")) {
      if (event.payload.kind === "unknown-tool") stats.unknown++;
      else if (event.payload.kind === "invalid-response") stats.invalid++;
    }
    const review = events
      .filter((e) => e.eventType === "SUBAGENT_RESULT" && e.payload.role === "verifier")
      .map((e) => e.payload.ok === true);
    const test = final !== source ? await score(e, final) : null;
    const provisional =
      candidate !== "" && candidate !== source && candidate !== final
        ? await score(e, candidate)
        : null;
    const stage = test?.stage ?? "unchanged";
    const pass = completed && stage === "passed" && !outside && stats.denied === 0;
    if (final !== source) await writeFile(join(output, key + ".txt"), final, { mode: 0o600 });
    if (provisional)
      await writeFile(join(output, key + "-unlanded.txt"), candidate, { mode: 0o600 });
    return {
      exercise: e.id,
      arm,
      seed,
      model: desired,
      suiteId,
      image: nodeImage,
      lockHash: test?.lockHash ?? null,
      ...stats,
      ms,
      gradeMs: test?.ms ?? 0,
      calls,
      roles,
      review,
      edits: events.filter((e) => e.eventType === "TOOL_RESULT" && e.payload.ok === true).length,
      repairs: events.filter((e) => e.eventType === "REPAIR_ATTEMPTED").length,
      outside,
      completed,
      failure,
      stage,
      unlanded: provisional?.stage ?? null,
      solutionHash: final === source ? null : digest(final),
      pass,
    };
  } finally {
    globalThis.fetch = fetchReal;
    try {
      await app.close();
    } finally {
      await fixture.cleanup();
    }
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await mkdir(root, { recursive: true });
  const output = await mkdtemp(join(root, "exercises-"));
  console.error(output);
  const cacheDir = join(output, "cache");
  if (!controlsOnly && (!endpoint || !/^https?:\/\/[^/?#@\\\s]+\/v1$/.test(endpoint)))
    throw Error("Set EVAL_BASE to an approved /v1 API");
  await preflight(output, cacheDir);
  if (!controlsOnly && endpoint) {
    const list = await localFetch(endpoint + "/models", {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    const models = z
      .object({ data: z.array(z.object({ id: z.string() })) })
      .parse(await list.json())
      .data.filter((m) => m.id.split("/").at(-1) === desired);
    if (!list.ok || models.length !== 1) throw Error("Expected exactly one Inkling 2 Mini");
    for (const [index, seed] of seeds.entries()) {
      for (const [n, e] of exercises.entries()) {
        const order: Arm[] = (index + n) % 2 === 0 ? ["direct", "agent"] : ["agent", "direct"];
        for (const arm of order) {
          const result = await attempt(e, arm, seed, endpoint, models[0]!.id, output, (ex, src) =>
            grade(cacheDir, ex, src),
          );
          await appendFile(join(output, "runs.jsonl"), JSON.stringify(result) + "\n", {
            mode: 0o600,
          });
          console.log(
            e.id,
            seed,
            arm,
            result.pass,
            result.stage,
            result.requests,
            result.ms,
            result.review,
            result.failure,
          );
          if (["cache", "runtime", "snapshot", "install", "recipe"].includes(result.stage))
            throw Error("Environment regression");
        }
      }
    }
  }
}
