// SPDX-License-Identifier: Apache-2.0
// Opt-in CLI only. Emit one bounded, content-free record after each isolated trial.
import { execFileSync } from "node:child_process";
import { closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, writeSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MicroKernel, type ToolExecutor } from "@scrapyard/kernel";
import ts from "typescript";
import { z } from "zod";
import { ToolRouter } from "../src/agents/tool-router.js";
import { createApp } from "../src/http/app.js";
import { localFetch } from "../src/local-network.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import { createPlan, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

import { rewriteExercises } from "./rewrite-exercises.js";

const completionReceipt = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullish(),
          tool_calls: z.array(z.object({ function: z.object({ name: z.string() }) })).nullish(),
        }),
        finish_reason: z.string().nullish(),
      }),
    )
    .min(1),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
  }),
});
const quality = process.argv.includes("--tool-quality");
const base = process.env.EVAL_BASE;
if (!base || !/^https?:\/\/[^/?#@\\\s]+\/v1$/.test(base))
  throw new Error("Set EVAL_BASE to the approved model API ending in /v1");
const endpoint: string = base;
const fetchReal = globalThis.fetch;
const model = quality ? process.env.EVAL_MODEL : "Inkling-2-Mini-UD-IQ4_XS.gguf";
if (!model) throw Error("Set EVAL_MODEL for the tool trial");
const response = await localFetch(endpoint + "/models", {
  redirect: "error",
  signal: AbortSignal.timeout(5000),
});
if (!response.ok) throw new Error("Model discovery failed");
const models = z
  .object({ data: z.array(z.object({ id: z.string() })) })
  .parse(await response.json());
const matched = models.data.filter((entry) => entry.id.split("/").at(-1) === model);
if (matched.length !== 1) throw new Error("Expected one matching model");
const modelId = matched[0]!.id;
type Sample = {
  id: string;
  old: string;
  next: string;
  objective?: string;
  expected?: Record<string, string>;
  files: Record<string, string>;
};
const cases: Sample[] = [
  {
    id: "local",
    old: "addTax",
    next: "withTax",
    files: {
      "calc.ts":
        'export function addTax(n: number) {\n\treturn n + 5;\n}\nexport const total = addTax(10);\nexport const note = "addTax";\n',
    },
  },
  {
    id: "import",
    old: "quoteFee",
    next: "computeFee",
    files: {
      "calc.ts": "export function quoteFee(n: number) {\n\treturn n * 3;\n}\n",
      "main.ts":
        'import { quoteFee } from "./calc";\nexport const invoice = quoteFee(11);\nexport const note = "quoteFee";\n',
    },
  },
  {
    id: "shadow",
    old: "countHits",
    next: "totalHits",
    files: {
      "calc.ts":
        "export function countHits(xs: number[]) {\n\treturn xs.length;\n}\nexport const result = countHits([0]);\n",
      "main.ts":
        'import { countHits } from "./calc";\nexport const size = countHits([1, 2]);\nexport function passthrough(countHits: number) {\n\treturn countHits;\n}\n',
    },
  },
];

if (quality) cases.push(...rewriteExercises);

async function run(c: Sample, arm: "baseline" | "candidate", seed: number) {
  const fixture = await fixtureWorkspace();
  let app: ReturnType<typeof createApp> | undefined;
  try {
    const files = Object.keys(c.files);
    if (c.expected) await mkdir(join(fixture.repoPath, "src"));
    for (const [path, content] of Object.entries(c.files))
      await writeFile(join(fixture.repoPath, path), content);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: fixture.repoPath, encoding: "utf8" });
    git("add", "--", ...files);
    git("commit", "-qm", "Synthetic rename task");
    app = createApp(fixture.settings, new FakePlanningModel());
    const { store, engine, agentDefinitions, pluginBus, messageCodec } = app.services;
    const objective =
      c.objective ??
      "把 calc.ts 匯出的函式 " +
        c.old +
        " 重新命名為 " +
        c.next +
        "，同時更新所有引用。保留原有格式、字串及同名但不同作用域的符號。使用工具直接完成修改，成功後簡短答覆。";
    const plan = createPlan(objective);
    plan.tasks[0]!.title = objective;
    const s = await engine.createSession("demo");
    await engine.submitPlan(s.id, plan);
    await engine.resolveApproval(s.id, true, engine.store.currentPlanSeq(s.id));
    const def = agentDefinitions.get("coder");
    const agentRunId = store.createAgentRun({
      sessionId: s.id,
      role: "coder",
      modelId,
      worktreePath: s.worktreePath,
    });

    const route = await new ToolRouter().route({
      definition: def,
      objective,
      taskTitle: objective,
      githubEnabled: false,
      hasMcpServers: false,
    });
    // v0.12.1 exposed only read and patch under the benchmark's restrictions.
    const gate = ["filesystem.read_file", "apply_patch"];
    if (arm === "candidate") gate.push(c.expected ? "ast_rewrite" : "lsp_refactor");
    const scoped = pluginBus.scoped({
      sessionId: s.id,
      agentRunId,
      role: "coder",
      groups: def.toolGroups,
      toolNames: route.toolNames.filter((name) => gate.includes(name)),
    });
    const descriptors = scoped
      .list()
      .map(({ name, group, description, readOnly, inputSchema }) => ({
        name,
        group,
        description,
        readOnly,
        ...(inputSchema ? { inputSchema } : {}),
      }));
    if (quality && descriptors.length !== gate.length) throw Error("Unexpected tool routing");
    const calls: string[] = [];
    const errors: string[] = [];
    const responses: string[] = [];
    let rejectedResponses = 0;
    const usage = { requests: 0, prompt: 0, completion: 0, truncated: 0 };
    let steps = 0,
      denied = 0,
      unsupported = 0,
      final = false,
      failure: string | null = null;
    const start = performance.now();
    globalThis.fetch = async (url, init) => {
      if (url !== endpoint + "/chat/completions") throw new Error("Unexpected request");
      if (usage.requests >= 8) throw new Error("Request budget exceeded");
      usage.requests++;
      const r = await fetchReal(url, {
        ...init,
        redirect: "error",
        body: JSON.stringify({
          ...JSON.parse(String(init?.body)),
          seed,
          temperature: 0.15,
          max_tokens: 768,
          chat_template_kwargs: { enable_thinking: false },
        }),
      });
      if (r.ok) {
        const raw = completionReceipt.parse(await r.clone().json());
        const message = raw.choices?.[0]?.message;
        responses.push(
          message?.tool_calls?.length ? "native-tool" : message?.content?.trim() ? "text" : "empty",
        );
        if (
          message?.tool_calls?.some(
            (call: { function?: { name?: string } }) =>
              !descriptors.some(
                (d) =>
                  call.function?.name === d.name ||
                  call.function?.name === d.name.replaceAll(".", "__"),
              ),
          )
        )
          rejectedResponses++;
        usage.prompt += raw.usage.prompt_tokens;
        usage.completion += raw.usage.completion_tokens;
        usage.truncated += Number(raw.choices?.[0]?.finish_reason === "length");
      }
      return r;
    };
    const agent = new OpenAICompatibleAgentModel(
      endpoint,
      modelId,
      "local",
      35,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      messageCodec,
    );
    const executor: ToolExecutor = {
      has: (name) => scoped.has(name),
      isReadOnly: (name) => scoped.isReadOnly(name),
      async execute(call, turn) {
        const { name, arguments: a } = call;
        calls.push(name);
        const path = name === "filesystem.read_file" ? a.path : a.filePath;
        const rewrite = name === "ast_rewrite";
        const scopeAllowed = rewrite
          ? (a.scope === "src/*.ts" ||
              a.scope === "src/**/*.ts" ||
              a.scope === "src/**" ||
              a.scope === undefined ||
              (typeof a.scope === "string" && files.includes(a.scope))) &&
            a.lang === "typescript"
          : typeof path === "string" && files.includes(path);
        if (
          !scopeAllowed ||
          (name === "apply_patch" && a.action !== undefined && a.action !== "update") ||
          (name === "lsp_refactor" && (a.action !== "rename_symbol" || a.newName !== c.next))
        ) {
          denied++;
          throw new Error("Use only the supplied files and requested operation");
        }
        try {
          const out = await scoped.execute(call, turn);
          if (name === "filesystem.read_file") return out;
          if (rewrite && z.object({ dryRun: z.literal(true) }).safeParse(out).success) return out;
          const result = z
            .object({
              toolResult: z.object({ ok: z.boolean() }),
              files: z.array(z.string()).optional(),
              changes: z.number().optional(),
              introducedDiagnostics: z.array(z.unknown()).optional(),
            })
            .parse(out);
          if (!result.toolResult.ok) errors.push(name + ".rejected");
          return {
            ok: result.toolResult.ok,
            files: result.files,
            changes: result.changes,
            diagnostics: result.introducedDiagnostics?.length ?? 0,
          };
        } catch (error) {
          errors.push(name + ".error");
          throw new Error(String(error).replaceAll(fixture.root, "<fixture>").slice(0, 250));
        }
      },
    };
    const signal = AbortSignal.timeout(85000);
    const kernel = new MicroKernel(
      {
        async next(turn, stepSignal) {
          steps++;
          return (await agent.step(def, turn, descriptors, stepSignal)).step;
        },
      },
      executor,
      {
        maxSteps: 6,
        signal,
        onStep(step) {
          if (step.type === "tool")
            for (const call of step.calls?.length ? step.calls : [step.call])
              if (!scoped.has(call.name)) unsupported++;
        },
      },
    );
    try {
      await kernel.run({
        sessionId: s.id,
        agentRunId,
        objective,
        systemPrompt: def.systemPrompt,
        artifacts: { requiresWorkspaceEdit: true, thinkingLevel: "off", files: c.files },
      });
      final = true;
    } catch (error) {
      failure = signal.aborted
        ? "timeout"
        : usage.requests >= 8
          ? "requests"
          : /kernel exceeded/.test(String(error))
            ? "steps"
            : /neither tool_calls nor content/.test(String(error))
              ? "empty-response"
              : /unknown tool name/.test(String(error))
                ? "unknown-tool"
                : /invalid kernel step/.test(String(error))
                  ? "invalid-step"
                  : "model-or-kernel";
    }
    const ms = Math.round(performance.now() - start);
    let exact = true;

    for (const name of files) {
      const expected =
        c.expected?.[name] ??
        c.files[name]!.split("\n")
          .map((line) =>
            line.includes("const note =") ||
            line.includes("function passthrough(") ||
            line.includes("return countHits;")
              ? line
              : line.replaceAll(c.old, c.next),
          )
          .join("\n");
      const actual = await readFile(join(s.worktreePath, name), "utf8");
      if (actual !== expected) exact = false;
    }
    const changes = execFileSync("git", ["diff", "HEAD", "--name-only"], {
      cwd: s.worktreePath,
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      .filter(Boolean);
    const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], {
      cwd: s.worktreePath,
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      .filter(Boolean);

    const outside = [...changes, ...untracked].some((name) => !files.includes(name));
    const p = ts.createProgram(
      files.map((n) => join(s.worktreePath, n)),
      {
        noEmit: true,
        strict: true,
        types: [],
        skipLibCheck: true,
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
      },
    );

    const diagnostics = ts.getPreEmitDiagnostics(p).length;
    const pass = exact && !outside && !diagnostics && final && !denied && !unsupported;
    const record = JSON.stringify({
      task: c.id,
      arm,
      seed,
      tools: descriptors.map((d) => d.name),
      calls,
      errors,
      steps,
      ...usage,
      responses,
      rejectedResponses,
      ms,
      denied,
      unsupported,
      final,
      failure,
      exact,
      outside,
      diagnostics,
      pass,
    });
    writeSync(output, record + "\n");
    console.log(record);
    if (!pass && arm === "candidate") process.exitCode = 1;
  } finally {
    globalThis.fetch = fetchReal;
    try {
      await app?.close();
    } finally {
      await fixture.cleanup();
    }
  }
}
const arms = ["baseline", "candidate"] as const;
for (const dir of ["data", "data/agent-core-eval"]) {
  const info = lstatSync(dir, { throwIfNoEntry: false });
  if (!info) mkdirSync(dir, { mode: 0o700 });
  else if (!info.isDirectory()) throw new Error("Expected local evidence directory");
}
const destination = join(
  mkdtempSync(quality ? "data/agent-core-eval/tools-" : "data/agent-core-eval/rename-"),
  "trials.jsonl",
);
const output = openSync(destination, "wx", 0o600);
console.error("Writing paired model results to", destination);
try {
  const replay = process.argv.includes("--replay");
  const seeds = quality
    ? [641, 859]
    : replay
      ? [401]
      : process.argv.includes("--replicate")
        ? [401, 503]
        : [211, 307];
  for (const [round, seed] of seeds.entries()) {
    for (const [index, sample] of cases.entries()) {
      if (!quality && replay && sample.id !== "local") continue;
      for (const arm of (index + round) % 2 ? [...arms].reverse() : arms)
        await run(sample, arm, seed);
    }
  }
} finally {
  closeSync(output);
}
