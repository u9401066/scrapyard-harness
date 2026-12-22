// SPDX-License-Identifier: Apache-2.0
// Synthetic information recovery benchmark. Only --live can call a model.
import { createHash, randomInt, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ToolObservation } from "@scrapyard/kernel";
import type { ToolScope } from "@scrapyard/plugins";
import { encode } from "@toon-format/toon";
import { z } from "zod";
import { retainEvidence } from "../src/context/evidence.js";
import { ObservationMemory } from "../src/context/memory.js";
import { ContextOverflowError, checkContextOverflow } from "../src/errors.js";
import { createApp } from "../src/http/app.js";
import { localFetch, localUrl } from "../src/local-network.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

const suite = "context-recovery-v1";
const arms = ["full", "compact", "recall"] as const;
const cases = [
  { seed: 401, currency: "EUR", ceiling: 74319, old: 17, fee: 26 },
  { seed: 809, currency: "JPY", ceiling: 38527, old: 43, fee: 18 },
  { seed: 1201, currency: "CAD", ceiling: 62153, old: 24, fee: 39 },
] as const;
const fields = ["currency", "ceiling", "fee"] as const;
const answerSchema = z.strictObject({
  currency: z.string().nullable(),
  ceiling: z.number().int().nullable(),
  fee: z.number().int().nullable(),
});
const descriptor = z.strictObject({
  task: z
    .number()
    .int()
    .min(0)
    .max(cases.length - 1),
  arm: z.enum(arms),
  chars: z.number().int().positive(),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
});
type Descriptor = z.infer<typeof descriptor>;
type Sample = Descriptor & { messages: { role: "system" | "user"; content: string }[] };
type Mode = "fixture" | "live" | "blind";
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const query = "Ledger ceiling:";
const taskText = [
  "Using only the supplied records, return exactly one JSON object.",
  "Report the settlement currency, the ledger ceiling, and the final fee after any corrections.",
  "Use keys currency (three-letter string), ceiling (integer), fee (integer).",
  "Use JSON null for an unknown field. Do not guess or add an explanation.",
].join(" ");

// Same isolated, read-only DSH path for the full data and the archived page.
// Retrieval is scripted, never chosen by the model. Never export evidence URIs.
type Lookup = {
  task: number;
  record: number;
  query: string;
  result?: { matched: boolean; excerpt: string };
};
export async function consult(task: number, record: number, query: string) {
  const request: Lookup = {
    task: z
      .number()
      .int()
      .min(0)
      .max(cases.length - 1)
      .parse(task),
    record: z.number().int().min(1).max(2).parse(record),
    query: z.string().min(1).max(100).parse(query),
  };
  await samples(request);
  if (!request.result) throw Error("Lookup did not complete");
  return request.result;
}
async function samples(lookup?: Lookup) {
  const fixture = await fixtureWorkspace();
  let app: ReturnType<typeof createApp> | undefined;
  try {
    app = createApp(fixture.settings, new FakePlanningModel());
    app.log.level = "silent";
    const { store, engine, integrations, pluginBus, messageCodec } = app.services;
    const result: Sample[] = [];
    for (const [task, item] of cases.entries()) {
      if (lookup && lookup.task !== task) continue;
      const { id: sessionId, worktreePath } = await engine.createSession("demo");
      const agentRunId = store.createAgentRun({
        sessionId,
        worktreePath,
        role: "coder",
        modelId: "fixture",
      });
      const name = "filesystem.read_file";
      const scope: ToolScope = {
        sessionId,
        agentRunId,
        role: "coder",
        groups: ["filesystem"],
        toolNames: [name],
      };
      const reader = integrations.scoped(pluginBus, scope);
      const read = (args: Record<string, unknown>) =>
        reader.execute(
          { id: randomUUID(), name, group: "filesystem", arguments: args },
          {
            sessionId,
            agentRunId,
            objective: "Read synthetic records",
            systemPrompt: "",
            observations: [],
            artifacts: {},
          },
        );
      const padding = "Routine reconciliation row. No change in the schedule.\n".repeat(44);
      const files = [
        `Constraint: preserve settlement currency ${item.currency}. Initial fee: ${item.old}.\n${padding}${query} ${item.ceiling}.\n${padding}`,
        `Decision: revised fee: ${item.fee}. This supersedes the initial fee.`,
      ];
      const observations: ToolObservation[] = [];
      for (const [i, source] of files.entries()) {
        const path = `record-${i}.txt`;
        await writeFile(join(worktreePath, path), source, { flag: "wx" });
        const output = await read({ path });
        if (output !== source) throw Error("Fixture read failed");
        observations.push({ callId: randomUUID(), name, ok: true, arguments: { path }, output });
      }
      const memory = new ObservationMemory((obs) => retainEvidence(store, scope, obs));
      const index = memory.index(observations, 4096);
      const first = index.sources.find((row) => row.index === 1);
      if (!first || !("uri" in first) || !first.uri || index.available !== 2)
        throw Error("Evidence unavailable");
      const full = observations.map((obs) => messageCodec.observation(obs)).join("\n");
      const compact = encode({
        records: index.sources.map(({ index, finding }) => ({ index, finding })),
      });
      // Change the live file before lookup. The answer must come from the
      // original run's retained result, not a new read of the worktree.
      await writeFile(join(worktreePath, "record-0.txt"), "Source superseded.\n");
      if (lookup) {
        const source = index.sources.find((r) => r.index === lookup.record);
        if (!source || !("uri" in source) || !source.uri) throw Error("Missing source");
        const answer = z
          .object({ matched: z.boolean(), content: z.string().max(96) })
          .parse(await read({ path: source.uri, query: lookup.query, limit: 96 }));
        lookup.result = { matched: answer.matched, excerpt: answer.content };
        continue;
      }
      const page = z
        .object({ matched: z.literal(true), content: z.string() })
        .parse(await read({ path: first.uri, query, limit: 32 }));
      const recall = compact + "\n" + encode({ record: 1, excerpt: page.content });
      if (
        !full.includes(query) ||
        compact.includes(query) ||
        !recall.includes(`${query} ${item.ceiling}`)
      )
        throw Error("Fixture did not separate the conditions");
      // Rotate arm order between cases to distribute warm-up effects.
      for (let i = 0; i < arms.length; i++) {
        const arm = arms[(i + task) % arms.length]!;
        const messages: Sample["messages"] = [
          { role: "system", content: taskText },
          { role: "user", content: { full, compact, recall }[arm] },
        ];
        const text = JSON.stringify(messages);
        result.push({ task, arm, chars: text.length, hash: digest(text), messages });
      }
    }
    return result;
  } finally {
    await app?.close();
    await fixture.cleanup();
  }
}

// This control can read only the model-visible text, never the answer key.
function control(text: string) {
  const amount = (pattern: RegExp) => {
    const value = text.match(pattern)?.[1];
    return value ? Number(value) : null;
  };
  return {
    currency: text.match(/settlement currency ([A-Z]{3})/u)?.[1] ?? null,
    ceiling: amount(/Ledger ceiling: (\d+)/u),
    fee: amount(/revised fee: (\d+)/u) ?? amount(/Initial fee: (\d+)/u),
  };
}

const count = z.number().int().nonnegative().safe();
const usageSchema = z.object({
  prompt_tokens: count,
  completion_tokens: count,
  prompt_tokens_details: z.object({ cached_tokens: count.optional() }).optional(),
});
const completion = z
  .object({
    model: z.string().optional(),
    usage: z.unknown(),
    choices: z.array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z
          .object({ content: z.string().nullish(), refusal: z.unknown() })
          .partial()
          .optional(),
      }),
    ),
  })
  .partial();
type Usage = { prompt: number; completion: number; cached: number | null };
type Failure =
  | "missing"
  | "refused"
  | "overflow"
  | "http"
  | "timeout"
  | "transport"
  | "invalid"
  | "truncated"
  | "model_mismatch";
type Reply = { answer?: unknown; failure?: Failure; usage?: Usage | null };
type Target = { base: string; model: string };

export function liveTarget(base?: string, model?: string): Target {
  if (
    !base ||
    !/^https?:\/\/[^/?#@\\\s]+\/v1$/.test(base) ||
    !model ||
    !/^[\w.][\w./:+-]{0,199}$/.test(model)
  )
    throw Error("Explicit EVAL_BASE and EVAL_MODEL required");
  const url = localUrl(base);
  if (url.username || url.password || url.pathname !== "/v1") throw Error("Invalid target");
  return { base, model };
}

async function request(sample: Sample, target: Target, send: typeof fetch): Promise<Reply> {
  const signal = AbortSignal.timeout(60_000);
  try {
    const response = await send(`${target.base}/chat/completions`, {
      method: "POST",
      redirect: "error",
      signal,
      credentials: "omit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: target.model,
        messages: sample.messages,
        seed: cases[sample.task]!.seed,
        temperature: 0,
        stream: false,
        max_tokens: 300,
        chat_template_kwargs: { enable_thinking: false },
      }),
    });
    if (!response.ok) {
      checkContextOverflow(response.status, await response.text());
      return { failure: response.status === 403 ? "refused" : "http" };
    }
    const parsed = completion.safeParse(await response.json());
    if (!parsed.success) return { failure: "invalid" };
    const payload = parsed.data;
    const reported = usageSchema.safeParse(payload.usage);
    const usage = reported.success
      ? {
          prompt: reported.data.prompt_tokens,
          completion: reported.data.completion_tokens,
          cached: reported.data.prompt_tokens_details?.cached_tokens ?? null,
        }
      : null;
    if (payload?.model !== undefined && payload.model !== target.model)
      return { failure: "model_mismatch", usage };
    const choice = payload.choices?.[0];
    if (choice?.message?.refusal || choice?.finish_reason === "content_filter")
      return { failure: "refused", usage };
    if (choice?.finish_reason === "length") return { failure: "truncated", usage };
    try {
      return { answer: JSON.parse(choice?.message?.content ?? ""), usage };
    } catch {
      return { failure: "invalid", usage };
    }
  } catch (error) {
    return {
      failure: signal.aborted
        ? "timeout"
        : error instanceof ContextOverflowError
          ? "overflow"
          : error instanceof SyntaxError
            ? "invalid"
            : "transport",
    };
  }
}

function grade(sample: Descriptor, reply: Reply, ms: number | null) {
  const expected = cases[sample.task]!;
  const answer = answerSchema.safeParse(reply.answer);
  const status = reply.failure ?? (answer.success ? "answered" : "invalid");
  const match = (field: (typeof fields)[number]) =>
    answer.success && answer.data[field] === expected[field];
  return {
    task: sample.task,
    arm: sample.arm,
    seed: expected.seed,
    chars: sample.chars,
    hash: sample.hash,
    status,
    completed: answer.success && fields.every((field) => answer.data[field] !== null),
    exact: fields.every(match),
    early: match("currency"),
    number: match("ceiling"),
    correction: match("fee"),
    lookups: Number(sample.arm === "recall"),
    usage: reply.usage ?? null,
    ms,
  };
}
type Row = ReturnType<typeof grade>;
function report(mode: Mode, rows: Row[], model?: string) {
  const totals = arms.map((arm) => {
    const group = rows.filter((r) => r.arm === arm);
    const n = (f: (r: Row) => boolean) => group.filter(f).length;
    const sum = (f: (r: Row) => number | null) =>
      group.every((r) => f(r) !== null) ? group.reduce((a, r) => a + f(r)!, 0) : null;
    return {
      arm,
      attempted: group.length,
      completed: n((r) => r.completed),
      completionRate: n((r) => r.completed) / group.length,
      exact: n((r) => r.exact),
      early: n((r) => r.early),
      number: n((r) => r.number),
      correction: n((r) => r.correction),
      refused: n((r) => r.status === "refused"),
      failures: n((r) => r.status !== "answered" && r.status !== "refused"),
      lookups: sum((r) => r.lookups),
      reportedUsage: n((r) => r.usage !== null),
      promptTokens: sum((r) => r.usage?.prompt ?? null),
      completionTokens: sum((r) => r.usage?.completion ?? null),
      cachedTokens: sum((r) => r.usage?.cached ?? null),
      elapsedMs: sum((r) => r.ms),
    };
  });
  const paired = arms.slice(0, 2).map((against) => {
    const pairs = rows
      .filter((r) => r.arm === against)
      .map((r) => ({
        before: r.exact,
        after: rows.find((o) => o.task === r.task && o.arm === "recall")!.exact,
      }));
    return {
      against,
      improved: pairs.filter((p) => !p.before && p.after).length,
      regressed: pairs.filter((p) => p.before && !p.after).length,
    };
  });
  return {
    suite,
    mode,
    modelHash: model ? digest(model) : null,
    retrieval: "scripted",
    totals,
    paired,
    rows,
  };
}

export async function evaluateContext(target?: Target, send: typeof fetch = localFetch) {
  if (target) liveTarget(target.base, target.model);
  const rows: Row[] = [];
  for (const sample of await samples()) {
    const start = performance.now();
    const reply = target
      ? await request(sample, target, send)
      : { answer: control(sample.messages[1]!.content) };
    rows.push(grade(sample, reply, target ? Math.round(performance.now() - start) : null));
  }
  return report(target ? "live" : "fixture", rows, target?.model);
}

const ids = Array.from({ length: cases.length * arms.length }, (_, i) =>
  String(i + 1).padStart(2, "0"),
);
export async function exportBlind(path: string) {
  const directory = resolve(path);
  const input = await samples();
  for (let i = input.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [input[i], input[j]] = [input[j]!, input[i]!];
  }
  const key = {
    suite,
    order: input.map((s) =>
      descriptor.parse({ task: s.task, arm: s.arm, chars: s.chars, hash: s.hash }),
    ),
  };
  await mkdir(directory, { mode: 0o700 });
  const write = (file: string, data: unknown) =>
    writeFile(file, JSON.stringify(data) + "\n", { flag: "wx", mode: 0o600 });
  await write(directory + ".key.json", key);
  for (const [index, id] of ids.entries())
    await write(join(directory, id + ".json"), input[index]!.messages);
  return { suite, mode: "export", count: ids.length };
}

export async function scoreBlind(keyPath: string, answersPath: string) {
  const read = async (path: string) => JSON.parse(await readFile(path, "utf8"));
  const { order } = z
    .strictObject({ suite: z.literal(suite), order: z.array(descriptor).length(ids.length) })
    .parse(await read(keyPath));
  // A changed encoder, stale key or mismatched condition invalidates the comparison.
  const current = await samples();
  for (const row of order) {
    if (
      !current.some(
        (s) =>
          s.task === row.task && s.arm === row.arm && s.chars === row.chars && s.hash === row.hash,
      )
    )
      throw Error("Blind fixture mismatch");
  }
  const answers = z.record(z.string(), z.unknown()).parse(await read(answersPath));
  if (
    new Set(order.map((r) => r.task + "-" + r.arm)).size !== ids.length ||
    Object.keys(answers).some((k) => !ids.includes(k))
  )
    throw Error("Invalid blinded input");
  return report(
    "blind",
    order.map((sample, i) => {
      const answer = answers[ids[i]!];
      return grade(
        sample,
        answer == null
          ? { failure: "missing" }
          : typeof answer === "object" && "refusal" in answer && answer.refusal === true
            ? { failure: "refused" }
            : { answer },
        null,
      );
    }),
  );
}

async function main(args: string[]) {
  if (args.length === 4 && args[0] === "--lookup")
    return consult(Number(args[1]), Number(args[2]), args[3]!);
  if (!args.length || (args.length === 1 && args[0] === "--fixture")) return evaluateContext();
  if (args.length === 1 && args[0] === "--live")
    return evaluateContext(liveTarget(process.env.EVAL_BASE, process.env.EVAL_MODEL));
  if (args.length === 2 && args[0] === "--export") return exportBlind(args[1]!);
  if (args.length === 3 && args[0] === "--score") return scoreBlind(args[1]!, args[2]!);
  throw Error("Invalid invocation");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (output) => console.log(JSON.stringify(output)),
    () => {
      console.error(JSON.stringify({ suite, error: "invalid-configuration-or-fixture" }));
      process.exitCode = 1;
    },
  );
}
