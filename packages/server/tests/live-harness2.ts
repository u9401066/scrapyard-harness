// SPDX-License-Identifier: Apache-2.0
// Explicit opt-in synthetic ACT run. Only fixed fixture contents leave the test workspace.
import { execFileSync } from "node:child_process";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { harness2OptionsSchema } from "@scrapyard/protocol";
import { z } from "zod";
import { createApp } from "../src/http/app.js";
import { localFetch } from "../src/local-network.js";
import { checkInferenceResponse } from "../src/model/inference-catalog.js";
import { providerUsage } from "../src/model/usage.js";
import { createPlan, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

const endpoint = process.env.EVAL_BASE;
if (!endpoint || !/^https?:\/\/[^/?#@\\\s]+\/v1$/.test(endpoint))
  throw new Error("Set EVAL_BASE to an approved model API ending in /v1");
const options = harness2OptionsSchema.parse({
  mode: process.argv.includes("--parallel") ? "parallel" : "sequential",
  k: Number(process.argv.find((a) => a.startsWith("--k="))?.slice(4) ?? 1),
  seed: 401,
});
const realFetch = globalThis.fetch;
const configured = process.env.EVAL_MODEL;
const model =
  configured === undefined
    ? "Inkling-2-Mini-UD-IQ4_XS.gguf"
    : z
        .string()
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/)
        .parse(configured);
const models = await localFetch(endpoint + "/models", {
  redirect: "error",
  signal: AbortSignal.timeout(5000),
});
if (!models.ok) throw new Error("Model discovery failed");
const matches = z
  .object({ data: z.array(z.object({ id: z.string() })) })
  .parse(await models.json())
  .data.filter((m) =>
    configured === undefined ? m.id.split("/").at(-1) === model : m.id === model,
  );
if (matches.length !== 1) throw new Error("Expected exactly one matching model");
const fixture = await fixtureWorkspace();
const app = createApp(
  {
    ...fixture.settings,
    modelProvider: "openai",
    modelBaseUrl: endpoint,
    modelName: matches[0]!.id,
    modelTimeoutSeconds: 45,
  },
  new FakePlanningModel(),
);
app.log.level = "silent";
const input =
  'export function addTax(n: number) {\n\treturn n + 5;\n}\nexport const total = addTax(10);\nexport const note = "addTax";\n';
const expected = input
  .replace("function addTax", "function withTax")
  .replace("= addTax(", "= withTax(");
const objective =
  "把 calc.ts 匯出的函式 addTax 重新命名為 withTax，同時更新所有引用。保留原有格式、字串及同名但不同作用域的符號。使用工具直接完成修改，成功後簡短答覆。";
const plan = createPlan(objective);
plan.tasks[0]!.title = objective;
plan.tasks[0]!.verification =
  "Check the declaration, the call and the unchanged string literal in calc.ts.";
let calls = 0,
  tokens = 0;
const timeout = AbortSignal.timeout(240000 * options.k);
globalThis.fetch = async (url, init) => {
  if (url === endpoint + "/models" && init?.method === "GET") return realFetch(url, init);
  if (url !== endpoint + "/chat/completions" || calls >= 64 * options.k)
    throw new Error("Unexpected request or request limit reached");
  calls++;
  const body = JSON.parse(String(init?.body));
  const response = await realFetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.any([timeout, ...(init?.signal ? [init.signal] : [])]),
    body: JSON.stringify({
      ...body,
      seed: options.seed,
      max_tokens: 900,
      chat_template_kwargs: { enable_thinking: false },
    }),
  });
  await checkInferenceResponse(response, "after-send");
  if (response.ok) {
    const data = z
      .object({ model: z.string().optional(), usage: providerUsage.nullish() })
      .parse(await response.clone().json());
    if (configured !== undefined && data.model !== model)
      throw new Error("Model identity changed during evaluation");
    tokens += (data.usage?.prompt_tokens ?? 0) + (data.usage?.completion_tokens ?? 0);
  }
  return response;
};
try {
  await writeFile(join(fixture.repoPath, "calc.ts"), input);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  git(fixture.repoPath, "add", "--", "calc.ts");
  git(fixture.repoPath, "commit", "-qm", "Synthetic Harness² fixture");
  const { store, engine } = app.services;
  const session = await engine.createSession("demo");
  await engine.submitPlan(session.id, plan);
  await engine.resolveApproval(session.id, true, engine.store.currentPlanSeq(session.id));
  const trials: Record<string, unknown>[] = [];
  const unsubscribe = store.subscribe(session.id, (event) => {
    if (event.eventType !== "HARNESS2_TRIAL") return;
    const { phase, lane, outcome, approved, tactics, failures, tokens, ms } = event.payload;
    const trial = { phase, lane, outcome, approved, tactics, failures, tokens, ms };
    trials.push(trial);
    console.error(JSON.stringify(trial));
  });
  const start = performance.now();
  const response = await app.inject({
    method: "POST",
    url: "/v1/sessions/" + session.id + "/act",
    payload: { profile: "harness2", harness2: options },
  });
  unsubscribe();
  const ms = Math.round(performance.now() - start);
  const events = store.listEvents(session.id, 0, 1000);
  const adopted = events.filter((e) => e.eventType === "HARNESS2_ADOPTED");
  const reference = events.find((e) => e.seq === adopted[0]?.payload.reference);
  const selected = events.find((e) => e.seq === adopted[0]?.payload.selected);
  const sameAsReference =
    !!reference?.payload.digest && reference.payload.digest === selected?.payload.digest;
  const exact = (await readFile(join(session.worktreePath, "calc.ts"), "utf8")) === expected;
  const outside =
    git(session.worktreePath, "diff", "--name-only", "HEAD")
      .trim()
      .split("\n")
      .some((n) => n && n !== "calc.ts") ||
    !!git(session.worktreePath, "ls-files", "--others", "--exclude-standard").trim();
  const original = (await readFile(join(fixture.repoPath, "calc.ts"), "utf8")) === input;
  const cleaned = !(await readdir(fixture.settings.worktreeRoot)).some((n) =>
    n.includes("-candidate-"),
  );
  const pass =
    response.statusCode === 200 &&
    response.json().completedTaskIds.length === 1 &&
    adopted.length === 1 &&
    trials.length === 4 * options.k &&
    exact &&
    !outside &&
    original &&
    cleaned;
  console.log(
    JSON.stringify({
      model,
      ...options,
      calls,
      tokens,
      ms,
      trials,
      sameAsReference,
      adopted: adopted[0]?.payload.adopted ?? null,
      supported: adopted[0]?.payload.supported ?? null,
      rejected: events.filter((e) => e.eventType === "MODEL_RESPONSE_REJECTED").length,
      exact,
      outside,
      original,
      cleaned,
      pass,
    }),
  );
  if (!pass) process.exitCode = 1;
} finally {
  globalThis.fetch = realFetch;
  try {
    await app.close();
  } finally {
    await fixture.cleanup();
  }
}
