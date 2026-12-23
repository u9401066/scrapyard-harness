// SPDX-License-Identifier: Apache-2.0
import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { afterEach, expect, it, vi } from "vitest";
import { replacementStep } from "../src/code-mutate/whole-file.js";
import { contextBudget, estimateTokens, triggerTokens } from "../src/context/budget.js";
import { cleanObservation, ObservationMemory } from "../src/context/memory.js";
import { contextReport } from "../src/context/report.js";
import { ContextOverflowError, checkContextOverflow } from "../src/errors.js";
import { createApp } from "../src/http/app.js";
import { loadRuntimeManifestOverrides } from "../src/manifest-runtime.js";
import { FakePlanningModel, fixtureWorkspace, helloPatch } from "./helpers.js";

type Msg = {
  role: string;
  content: string | null;
  tool_calls?: { id: string }[];
  tool_call_id?: string;
};
const answer = (message: object) => Response.json({ choices: [{ message }] });
const finish = (artifact: object) =>
  answer({ content: JSON.stringify({ type: "final", content: "ok", artifact }) });
const call = (args: object) => ({
  id: randomUUID(),
  type: "function",
  function: { name: "filesystem.read_file", arguments: JSON.stringify(args) },
});
const reads = (...args: object[]) => answer({ content: null, tool_calls: args.map(call) });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanups.splice(0)) await close();
});

async function setup(compactionTriggerChars = 48000, contextReview = false, tokenizer = false) {
  const f = await fixtureWorkspace();
  const app = createApp(
    {
      ...f.settings,
      ...(tokenizer
        ? {
            modelRoutesJson: JSON.stringify({
              coder: {
                model: "fixture-count",
                harnessProfile: {
                  tokenizer: "llama-cpp",
                  contextWindow: 16000,
                  reserveTokens: 2000,
                  compactionTriggerRatio: 0.75,
                },
              },
            }),
          }
        : {}),
      contextReview,
      compactionTriggerChars,
      executionProfile: "fast",
      maxRepairRounds: 0,
    },
    new FakePlanningModel(),
  );
  cleanups.push(async () => {
    await app.close();
    await f.cleanup();
  });
  const { engine, store, multiAgent } = app.services;
  const session = await engine.createSession("demo");
  const id = session.id;
  const work = session.worktreePath;
  await engine.generatePlan(id, "Check records and update hello.txt");
  await engine.resolveApproval(id, true, engine.store.currentPlanSeq(id));
  const base = "/v1/sessions/" + id;
  const history: Msg[][] = [];
  const toolSets: string[][] = [];
  const lengths: number[] = [];
  const execute = async (
    respond: (step: number, messages: Msg[]) => Response | Promise<Response>,
    review?: (body: string) => Response | Promise<Response>,
    measure?: (path: string, body: string) => Response,
  ) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (measure && /\/(?:apply-template|tokenize)$/.test(String(_url)))
        return measure(String(_url), String(init?.body));
      const { messages } = JSON.parse(String(init?.body)) as { messages: Msg[] };
      if (review && messages[0]?.content?.includes("TOON sources"))
        return review(String(init?.body));
      const { role } = decode(messages[1]!.content!) as { role: string };
      if (role !== "coder") return finish({ approved: true, reason: "verified" });
      toolSets.push(
        (JSON.parse(String(init?.body)).tools ?? []).map(
          (t: { function: { name: string } }) => t.function.name,
        ),
      );
      history.push(messages);
      lengths.push(String(init?.body).length);
      return respond(history.length, messages);
    });
    return multiAgent.executeReadyTasks(id);
  };
  return { app, base, work, store, id, history, lengths, execute, toolSets };
}

it("[context.recall] keeps an early constraint through automatic compaction, reads hidden middle data by reference and never reopens a modified file", async () => {
  const { app, base, work, store, id, history, execute } = await setup();
  const first = path.join(work, "first.txt");
  const marker = "EUR ceiling is 307";
  await writeFile(
    first,
    "EARLY_FACT_XF91: preserve EUR.\n" +
      "x".repeat(3400) +
      "\nLocator: " +
      marker +
      "\n" +
      "z".repeat(3700),
  );
  for (let i = 1; i <= 7; i++)
    await writeFile(path.join(work, i + ".txt"), String(i) + "x".repeat(7100));
  let reference = "";
  const result = await execute(async (step, messages) => {
    if (step === 1) return reads({ path: "first.txt" });
    if (step <= 7) return reads({ path: step - 1 + ".txt" });
    if (step === 8) {
      const projection = messages.find((m) => m.content?.includes("workingStateProjection:"));
      if (!projection?.content) return finish({});
      const { memory } = decode(projection.content) as {
        memory: { sources: { uri: string; finding: string }[] };
      };
      reference = memory.sources.find((r) => r.finding?.includes("EARLY_FACT_XF91"))?.uri ?? "";
      await writeFile(first, "replacement text");
      return reads({ path: reference, query: "Locator:", limit: 40 });
    }
    if (step === 9 && JSON.stringify(messages).includes(marker))
      return finish({ patch: helloPatch() });
    return finish({});
  });
  const compacted = JSON.stringify(history[7]);
  expect(compacted).toContain("EARLY_FACT_XF91");
  expect(compacted).not.toContain(marker);
  expect(reference).toMatch(/^evidence:\/\//);
  expect(JSON.stringify(history[8])).toContain(marker);
  expect(await readFile(first, "utf8")).toBe("replacement text");
  expect(result.completedTaskIds).toHaveLength(1);
  const report = await app.inject({ method: "GET", url: base + "/context" });
  expect(report.headers["cache-control"]).toContain("no-store");
  expect(report.json()).toMatchObject({
    pending: false,
    totals: { auto: 1, manual: 0, repair: 0 },
    latest: { mode: "auto" },
  });
  expect(report.body).not.toContain(reference);
  expect(report.body).not.toContain("EARLY_FACT");
  expect(report.json().latest.afterTokens).toBeLessThan(report.json().latest.beforeTokens);
  expect(store.evolutionEventCounts(id).compactions).toBe(1);
  expect(store.database.prepare("SELECT count(*) n FROM context_evidence").get()?.n).toBe(0);
});

it("[context.manual] applies a queued projection to the running kernel and preserves the newest complete parallel batch", async () => {
  const { app, base, work, id, store, execute, history } = await setup();
  await writeFile(path.join(work, "first.txt"), "must retain decimal totals\n" + "q".repeat(5200));
  const status: number[] = [];
  const result = await execute(async (step) => {
    if (step === 1) return reads({ path: "first.txt" });
    if (step === 2) {
      const response = await app.inject({ method: "POST", url: base + "/compact" });
      status.push(
        response.statusCode,
        Number(response.json().queued),
        Number(contextReport(store, id).pending),
      );
      return reads({ path: "hello.txt" }, { path: "hello.txt", startLine: 1 });
    }
    return finish({ patch: helloPatch() });
  });
  expect(status).toEqual([200, 1, 1]);
  expect(result.completedTaskIds).toHaveLength(1);
  expect(JSON.stringify(history[2])).toContain("must retain decimal totals");
  expect(JSON.stringify(history[2])).not.toContain("q".repeat(220));
  const batch = history[2]!.flatMap((m) => m.tool_calls ?? []);
  expect(batch).toHaveLength(2);
  expect(history[2]!.filter((m) => m.role === "tool").map((m) => m.tool_call_id)).toEqual(
    batch.map((c) => c.id),
  );
  expect(contextReport(store, id)).toMatchObject({
    pending: false,
    totals: { manual: 1 },
    latest: { kept: 2, compacted: 1 },
  });
  store.appendEvent(id, store.getOrchestratorRunId(id), "CONTEXT_PROJECTED", {
    round: 1,
    taskId: "prior",
  });
  expect(contextReport(store, id).totals.repair).toBe(1);
  expect(store.evolutionEventCounts(id).compactions).toBe(0);
});

it("[context.overflow] recovers a rejected request once without replaying tools or duplicating the patch", async () => {
  const { work, store, id, history, execute } = await setup();
  await writeFile(path.join(work, "big.txt"), "must preserve EUR\n" + "y".repeat(12000));
  const result = await execute((step) => {
    if (step === 1) return reads({ path: "big.txt" });
    if (step === 2)
      return Response.json({ error: { code: "context_length_exceeded" } }, { status: 400 });
    return finish({ patch: helloPatch() });
  });
  expect(result.completedTaskIds).toHaveLength(1);
  expect(history).toHaveLength(3);
  expect(JSON.stringify(history[1])).toContain("evidence://");
  expect(JSON.stringify(history[2])).toContain("must preserve EUR");
  expect(JSON.stringify(history[2]).length).toBeLessThan(JSON.stringify(history[1]).length);
  expect(contextReport(store, id).totals.overflow).toBe(1);
  expect(await readFile(path.join(work, "hello.txt"), "utf8")).toBe("hello\nscrapyard\n");
});

it("[context.budget] prices Chinese separately, caps reserve and activates runtime watermarks with safe error classification", async () => {
  expect(estimateTokens("保留歐元")).toBeGreaterThan(estimateTokens("euro"));
  expect(
    triggerTokens(contextBudget({ contextWindow: 16000, triggerRatio: 0.9, reserveTokens: 3000 })),
  ).toBe(13000);
  expect(() => contextBudget({ contextWindow: 4096, reserveTokens: 4096 })).toThrow(/reserve/);
  expect(() => checkContextOverflow(400, "bad tool arguments")).not.toThrow();
  expect(() =>
    checkContextOverflow(
      400,
      JSON.stringify({
        error: { message: "bad tool arguments", input: "maximum context length exceeded" },
      }),
    ),
  ).not.toThrow();
  expect(() => checkContextOverflow(400, "maximum context length exceeded")).toThrow(
    ContextOverflowError,
  );
  const f = await fixtureWorkspace();
  cleanups.push(f.cleanup);
  await writeFile(
    path.join(f.repoPath, "scrapyard.manifest.yaml"),
    "llama_cpp:\n  watermarks:\n    soft_compaction_ratio: 0.66\n    sweet_spot_tokens: 12345\n    prune_tool_output_after_turns: 4\n",
  );
  expect(await loadRuntimeManifestOverrides(f.repoPath)).toMatchObject({
    softRatio: 0.66,
    sweetSpotTokens: 12345,
    pruneAfter: 4,
  });
  const term = {
    name: "terminal.exec",
    callId: "1",
    ok: true,
    output: { stdout: "\x1b[32mPASS\x1b[0m\r\n============\n0 errors", stderr: "" },
  };
  expect(cleanObservation(term).output).toMatchObject({ stdout: "PASS\n0 errors" });
  expect(term.output.stdout).toContain("============");
  const file = { ...term, name: "filesystem.read_file" };
  expect(cleanObservation(file)).toBe(file);
});

it("[context.repeated] keeps distinct early and later quotations across two projections and delivers the newest retrieved page even over the trigger", async () => {
  const { work, store, id, history, execute } = await setup(4000);
  await writeFile(
    path.join(work, "first.txt"),
    "must support EUR\n" +
      "a".repeat(3000) +
      "\nLocator: 307\n" +
      "b".repeat(5200) +
      "\n決定保留折扣",
  );
  await writeFile(path.join(work, "second.txt"), "修正限制為每單一次\n" + "c".repeat(5000));
  const result = await execute((step, messages) => {
    if (step === 1) return reads({ path: "first.txt" });
    if (step === 2) return reads({ path: "second.txt" });
    if (step === 3) return reads({ path: "evidence://index", query: "Locator:" });
    if (step === 4) {
      const page = messages.filter((m) => m.role === "tool").at(-1);
      if (!page?.content) return finish({});
      const response = decode(page.content) as {
        output: { matches: { uri: string; offset: number }[] };
      };
      const match = response.output.matches[0]!;
      return reads({ path: match.uri, offset: match.offset, limit: 4096 });
    }
    if (JSON.stringify(messages).includes("Locator: 307")) return finish({ patch: helloPatch() });
    return finish({});
  });
  expect(contextReport(store, id).totals.auto).toBeGreaterThanOrEqual(2);
  const view = JSON.stringify(history[2]);
  expect(view).toContain("must support EUR");
  expect(view).toContain("決定保留折扣");
  expect(view).toContain("修正限制為每單一次");
  expect(view).not.toContain("Locator: 307");
  expect(JSON.stringify(history[4])).toContain("Locator: 307");
  expect(result.completedTaskIds).toHaveLength(1);
});

it("[context.nogain] keeps the original messages and acknowledges an unhelpful manual request without counting a saving", async () => {
  const { app, base, store, id, execute, history } = await setup();
  await app.inject({ method: "POST", url: base + "/compact" });
  const result = await execute((step) =>
    step === 1 ? reads({ path: "hello.txt" }) : finish({ patch: helloPatch() }),
  );
  expect(result.completedTaskIds).toHaveLength(1);
  expect(history[1]?.filter((m) => m.role === "tool")).toHaveLength(1);
  expect(contextReport(store, id)).toMatchObject({
    pending: false,
    skipped: "no-gain",
    totals: { manual: 0 },
  });
});

it("[context.cost] compares full request sizes for identical seven-read tasks with real worktrees, TOON and model adapter", async () => {
  async function trial(compact: boolean) {
    const { work, history, lengths, execute } = await setup(compact ? 48000 : 500000);
    await writeFile(
      path.join(work, "scrapyard.manifest.yaml"),
      "llama_cpp:\n  watermarks:\n    prune_tool_output_after_turns: " + (compact ? 3 : 64) + "\n",
    );
    for (let i = 1; i <= 7; i++)
      await writeFile(
        path.join(work, i + ".txt"),
        (i === 1 ? "EARLY_FACT_XF91: preserve EUR." : "Line " + i + " ") + "x".repeat(7100) + "\n",
      );
    const result = await execute((step) =>
      step <= 7 ? reads({ path: step + ".txt" }) : finish({ patch: helloPatch() }),
    );
    expect(result.completedTaskIds).toHaveLength(1);
    const last = history[7]!;
    expect(JSON.stringify(last)).toContain("EARLY_FACT_XF91");
    expect(last.filter((m) => m.role === "tool")).toHaveLength(compact ? 1 : 7);
    vi.restoreAllMocks();
    return lengths[7]!;
  }
  const full = await trial(false);
  const reduced = await trial(true);
  expect(reduced).toBeLessThan(full * 0.6);
  console.info("Synthetic model request characters", { full, reduced });
});

it("[context.hooks] protects complete recent batches and invalidates a live run's previous projection when settings change", async () => {
  const { work, store, id, history, execute, app, base } = await setup(4000);
  await writeFile(path.join(work, "big.txt"), "must remember EUR\n" + "y".repeat(5700));
  const statuses: number[] = [];
  const result = await execute(async (step) => {
    if (step === 1) return reads({ path: "big.txt" });
    if (step === 2) {
      const reply = await app.inject({
        method: "POST",
        url: base + "/context-policy",
        payload: { action: "set", version: 0, profile: "preserve", inherit: true },
      });
      statuses.push(reply.statusCode);
      return reads({ path: "hello.txt" }, { path: "hello.txt" });
    }
    return finish({ patch: helloPatch() });
  });
  expect(statuses).toEqual([200]);
  expect(result.completedTaskIds).toHaveLength(1);
  expect(JSON.stringify(history[1])).not.toContain("y".repeat(450));
  expect(JSON.stringify(history[2])).toContain("y".repeat(450));
  expect(history[2]?.filter((m) => m.role === "tool")).toHaveLength(3);
  expect(contextReport(store, id)).toMatchObject({
    skipped: "policy",
    policy: { profile: "preserve" },
    totals: { auto: 1 },
  });
});

it("[summary.integration] dispatches verified, scoped excerpts only after independent review and never exposes model data in the report", async () => {
  const { work, app, base, store, id, history, execute } = await setup(4000, true);
  const config = await app.inject({
    method: "POST",
    url: base + "/context-policy",
    payload: { action: "set", version: 0, profile: "balanced", inherit: true, review: true },
  });
  expect(config.statusCode).toBe(200);
  const line = "Ledger ceiling: 307 EUR";
  await writeFile(
    path.join(work, "review.txt"),
    "must support EUR\n" + "a".repeat(2900) + "\n" + line + "\n" + "b".repeat(2700),
  );
  const requests: string[] = [];
  const result = await execute(
    async (step, messages) => {
      if (step === 1) return reads({ path: "review.txt" });
      if (step === 2) {
        await vi.waitFor(() => expect(contextReport(store, id).review?.state).toBe("accepted"), {
          timeout: 2000,
          interval: 10,
        });
        return reads({ path: "hello.txt" });
      }
      if (step === 3 && JSON.stringify(messages).includes(line))
        return finish({ patch: helloPatch() });
      return finish({});
    },
    (body) => {
      requests.push(body);
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify(
                requests.length === 1
                  ? { selections: [{ index: 1, quote: line }] }
                  : { decision: "accept" },
              ),
            },
          },
        ],
        usage: { prompt_tokens: 210, completion_tokens: 20 },
      });
    },
  );
  expect(requests).toHaveLength(2);
  expect(requests.join("")).not.toMatch(
    /evidence:\/\/|review\.txt|Check records and update|hello\.txt|aaaaaa/,
  );
  expect(requests[0]).toContain(line);
  expect(JSON.stringify(history[2])).toContain("reviewedExcerpts");
  expect(JSON.stringify(history[2])).toContain("must support EUR");
  expect(result.completedTaskIds).toHaveLength(1);
  const response = await app.inject({ method: "GET", url: base + "/context" });
  expect(response.json().review).toMatchObject({
    state: "accepted",
    used: 1,
    calls: 2,
    chargedTokens: 460,
  });
  expect(response.body).not.toContain("Ledger");
  expect(
    JSON.stringify(store.listEvents(id).filter((e) => e.eventType === "CONTEXT_SUMMARY_STATUS")),
  ).not.toContain(line);
});
it("[summary.consent] disallows bypassing operator opt-in and drops a delayed result when preferences are revoked", async () => {
  const first = await setup();
  const body = { action: "set", version: 0, profile: "balanced", inherit: true, review: true };
  expect(
    (await first.app.inject({ method: "POST", url: first.base + "/context-policy", payload: body }))
      .statusCode,
  ).toBe(409);
  const { work, app, base, store, id, execute } = await setup(4000, true);
  await app.inject({ method: "POST", url: base + "/context-policy", payload: body });
  await writeFile(
    path.join(work, "delayed.txt"),
    "must support EUR\n" + "a".repeat(3100) + "\nLimit: 221\n" + "b".repeat(3700),
  );
  let resolve!: (value: Response) => void;
  const waiting = new Promise<Response>((done) => {
    resolve = done;
  });
  let calls = 0;
  const result = await execute(
    async (step) => {
      if (step === 1) return reads({ path: "delayed.txt" });
      if (step === 2) {
        await app.inject({
          method: "POST",
          url: base + "/context-policy",
          payload: { action: "reset", version: 1 },
        });
        resolve(
          answer({ content: JSON.stringify({ selections: [{ index: 1, quote: "Limit: 221" }] }) }),
        );
        return reads({ path: "hello.txt" });
      }
      return finish({ patch: helloPatch() });
    },
    () => {
      calls++;
      return waiting;
    },
  );
  expect(result.completedTaskIds).toHaveLength(1);
  expect(calls).toBe(1);
  expect(contextReport(store, id).review).toMatchObject({ state: "cancelled", calls: 1, used: 0 });
});

it("[context.meter] uses route measurements to trigger compaction and keeps per-prompt counts separate from total billing", async () => {
  const { id, store, work, history, execute } = await setup(48000, false, true);
  await writeFile(path.join(work, "record.txt"), "x".repeat(3200));
  const rendered: string[] = [];
  const result = await execute(
    async (step) => {
      const response =
        step === 1
          ? reads({ path: "record.txt" })
          : step === 2
            ? answer({ content: null })
            : finish({ patch: helloPatch() });
      return Response.json({
        ...((await response.json()) as { choices: unknown[] }),
        usage: {
          prompt_tokens: step === 1 ? 2020 : step === 2 ? 4200 : 4700,
          completion_tokens: 10,
        },
      });
    },
    undefined,
    (path, body) => {
      if (path.endsWith("/apply-template")) {
        const value = JSON.parse(body);
        rendered.push(JSON.stringify(value.messages));
        return Response.json({ prompt: body });
      }
      return Response.json({
        tokens: Array(JSON.parse(body).content.includes("x".repeat(1200)) ? 13000 : 2123).fill(1),
      });
    },
  );
  expect(result.completedTaskIds).toHaveLength(1);
  expect(rendered).toContain(JSON.stringify(history[0]));
  expect(rendered).toContain(JSON.stringify(history[1]));
  expect(rendered.length).toBeGreaterThan(2);
  expect(contextReport(store, id).totals.auto).toBeGreaterThan(0);
  const events = store
    .listEvents(id)
    .filter((e) => e.eventType === "LEASE_RENEWED" && e.payload.contextMeter);
  expect(events.some((e) => e.payload.promptTokens === 8900)).toBe(true);
  expect(events.some((e) => JSON.stringify(e.payload.contextMeter).includes("record.txt"))).toBe(
    false,
  );
  expect(events.map((e) => e.payload.contextMeter)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        source: "llama-cpp",
        actual: 2020,
        tokenized: 2123,
        window: 16000,
      }),
      expect.objectContaining({
        source: "llama-cpp",
        actual: 4200,
        tokenized: 2123,
        window: 16000,
      }),
    ]),
  );
  expect(contextReport(store, id).meter?.estimated).toBeGreaterThan(0);
});

it("[dynamic.cards] sends a reversible title and brief on the first eligible read and appends the original page without rewriting previous messages", async () => {
  const { work, history, execute, app } = await setup();
  await writeFile(
    path.join(work, "scrapyard.manifest.yaml"),
    "context_management:\n  mode: brief\n",
  );
  const file = path.join(work, "ledger.txt");
  const marker = "Ledger ceiling: 53218.";
  await writeFile(
    file,
    "Constraint: keep EUR.\n" +
      "line item\n".repeat(230) +
      marker +
      "\n" +
      "more items\n".repeat(230),
  );
  const result = await execute(async (step, messages) => {
    if (step === 1) return reads({ path: "ledger.txt" });
    if (step === 2) {
      const text = messages.at(-1)?.content ?? "";
      const uri = text.match(/evidence:\/\/[a-f0-9]{32}/)?.[0];
      if (!uri) return finish({});
      await writeFile(file, "changed");
      return reads({ path: uri, query: "Ledger ceiling:", limit: 80 });
    }
    return finish({ patch: helloPatch() });
  });
  expect(history[1]?.at(-1)?.content).toContain("title: ledger.txt");
  expect(history[1]?.at(-1)?.content).toContain("keep EUR");
  expect(history[1]?.at(-1)?.content).not.toContain(marker);
  expect(history[2]?.at(-1)?.content).toContain(marker);
  expect(history[2]?.slice(0, history[1]!.length)).toEqual(history[1]);
  expect(result.completedTaskIds).toHaveLength(1);
  expect(app.services.agentPlugins.get("scrapyard-context")?.skills).toHaveLength(1);
});
it("[dynamic.settings] rejects unknown strategies and invalid retention limits in worktrees", async () => {
  const { work } = await setup();
  for (const option of ["mode: unbounded", "brief_min_chars: 1", "allow_network: true"]) {
    await writeFile(
      path.join(work, "scrapyard.manifest.yaml"),
      "context_management:\n  " + option + "\n",
    );
    await expect(loadRuntimeManifestOverrides(work)).rejects.toThrow();
  }
});

it("[dynamic.cache] changes old batches together and distinguishes missing cache usage, zero hits and first streamed response", async () => {
  const { work, execute, history, store, id } = await setup();
  await writeFile(
    path.join(work, "scrapyard.manifest.yaml"),
    "context_management:\n  mode: batch\n  batch_size: 3\nkv_cache_policy:\n  freeze_system_prefix: true\n",
  );
  for (let n = 1; n <= 6; n++)
    await writeFile(
      path.join(work, n + ".txt"),
      "Constraint: sample " + n + "\n" + "a".repeat(1600),
    );
  const result = await execute(async (step) => {
    const resp = step <= 6 ? reads({ path: step + ".txt" }) : finish({ patch: helloPatch() });
    const data = (await resp.json()) as { choices: [{ message: { content: string | null } }] };
    const usage = {
      prompt_tokens: 1000,
      completion_tokens: 16,
      ...(step === 1 ? {} : { prompt_tokens_details: { cached_tokens: step === 2 ? 0 : 800 } }),
    };
    if (step !== 7) return Response.json({ ...data, usage });
    const chunk = { choices: [{ delta: { content: data.choices[0].message.content } }], usage };
    return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
  });
  expect(result.completedTaskIds).toHaveLength(1);
  for (let n = 1; n <= 5; n++)
    expect(history[n]?.slice(0, history[n - 1]!.length)).toEqual(history[n - 1]);
  expect(history[6]?.slice(0, 2)).toEqual(history[0]);
  const bodies = history[6]!.filter((m) => m.role === "tool");
  expect(bodies.map((m) => m.content?.includes("evidence://"))).toEqual([
    true,
    true,
    true,
    false,
    false,
    false,
  ]);
  const meters = store
    .listEvents(id)
    .filter((e) => e.eventType === "LEASE_RENEWED")
    .map((e) => e.payload.contextMeter)
    .filter(Boolean);
  expect(meters[0]).not.toHaveProperty("cached");
  expect(meters).toContainEqual(expect.objectContaining({ cached: 0 }));
  expect(meters).toContainEqual(
    expect.objectContaining({ cached: 800, firstDeltaMs: expect.any(Number), strategy: "batch" }),
  );
  expect(contextReport(store, id).cache).toMatchObject({ input: 6000, cached: 4000, samples: 6 });
});

it("[dynamic.edit] sends a minimal tool set and routes whole file suggestions back through an existing native patch step", async () => {
  const { store, id, work, execute, history, toolSets } = await setup();
  store.changeContext(id, {
    action: "set",
    version: 0,
    profile: "balanced",
    inherit: true,
    minimal: true,
    editor: "whole-file",
    strategy: "adaptive",
  });
  const result = await execute(async (step) =>
    step === 1
      ? reads({ path: "hello.txt" })
      : step === 2
        ? finish({ replacement: { filePath: "hello.txt", content: "hello world\n" } })
        : finish({}),
  );
  expect(history[0]?.[1]?.content).toContain("replacement");
  expect(toolSets[0]).toContain("apply_patch");
  expect(toolSets[0]).toHaveLength(4);
  expect(
    history[2]?.some((m) => m.tool_calls?.length && JSON.stringify(m).includes("apply_patch")),
  ).toBe(true);
  expect(result.completedTaskIds).toHaveLength(1);
  expect(await readFile(path.join(work, "hello.txt"), "utf8")).toBe("hello world\n");
  expect(contextReport(store, id).meter?.strategy).toBe("adaptive");
});
it("[dynamic.adaptive] keeps historical cards stable, promotes new full reads after repeated lookups and never folds a retrieved page", async () => {
  const { store, id, work, execute, history } = await setup();
  store.changeContext(id, {
    action: "set",
    version: 0,
    profile: "balanced",
    inherit: true,
    strategy: "adaptive",
  });
  for (const file of ["a", "b"])
    await writeFile(
      path.join(work, file + ".txt"),
      "Constraint: keep " + file + "\n" + "x".repeat(3600) + "\nAmount: 77273\n",
    );
  let uri = "";
  await execute(async (step, messages) => {
    if (step === 1) return reads({ path: "a.txt" });
    if (step === 2) uri = messages.at(-1)?.content?.match(/evidence:\/\/[a-f0-9]{32}/)?.[0] ?? "";
    if (step === 2 || step === 3) return reads({ path: uri, query: "Amount:", limit: 50 });
    if (step === 4) return reads({ path: "b.txt" });
    return finish({ patch: helloPatch() });
  });
  expect(uri).toContain("evidence://");
  expect(history[2]?.at(-1)?.content).toContain("77273");
  expect(history[4]?.slice(0, history[1]!.length)).toEqual(history[1]);
  expect(history[4]?.at(-1)?.content).toContain("x".repeat(300));
});

it("[dynamic.stale] rejects a stale, partial or unsafe read before returning any mutation", async () => {
  const { work } = await setup();
  const input = { filePath: "hello.txt", content: "edited\n" };
  const read = {
    callId: "one",
    name: "filesystem.read_file",
    arguments: { path: input.filePath },
    ok: true,
    output: "hello\n",
  };
  await expect(
    replacementStep(work, input, [{ ...read, arguments: { ...read.arguments, limit: 20 } }]),
  ).rejects.toThrow(/full/);
  await expect(
    replacementStep(work, { ...input, filePath: "../untrusted" }, [read]),
  ).rejects.toThrow(/bounded/);
  await writeFile(path.join(work, input.filePath), "concurrent update\n");
  await expect(replacementStep(work, input, [read])).rejects.toThrow(/changed/);
  expect(await readFile(path.join(work, input.filePath), "utf8")).toBe("concurrent update\n");
});

it("[context.unencodable] does not treat unencodable context as a cheap empty message", () => {
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  const custom = {
    toJSON() {
      throw Error("broken serializer");
    },
    toString() {
      throw Error("no coercion");
    },
  };
  for (const input of [loop, 42n, custom]) {
    const tokens = estimateTokens(input);
    expect(Number.isSafeInteger(tokens)).toBe(true);
    expect(tokens).toBeGreaterThan(4194304);
  }
  expect(estimateTokens("hello world")).toBe(4);
  expect(estimateTokens({ message: "你好" })).toBe(7);
  expect(estimateTokens("😀🎉")).toBe(5);
  expect(estimateTokens(undefined)).toBe(0);
});

it("[input.beforecompact] refines identical reads before metering and still compacts when the project opts out", async () => {
  for (const refine of [true, false]) {
    const { work, execute, history, store, id } = await setup(4000);
    await writeFile(path.join(work, "big.txt"), "unique-read-marker" + "A".repeat(2500));
    await writeFile(
      path.join(work, "scrapyard.manifest.yaml"),
      `context_management:\n  refinement:\n    sources: ${refine ? "[reads]" : "[]"}\n    min_repeat_chars: 180\n    skill_catalog_tokens: 256\n`,
    );
    const result = await execute((step) =>
      step <= 3 ? reads({ path: "big.txt" }) : finish({ patch: helloPatch() }),
    );
    expect(result.completedTaskIds).toHaveLength(1);
    const events = store.listEvents(id, 0, 1000);
    const projections = events.filter(
      (e) => e.eventType === "CONTEXT_PROJECTED" && e.payload.mode === "mid-loop",
    );
    if (refine) {
      expect(projections).toHaveLength(0);
      const last = history[3] ?? [];
      const results = last.filter((m) => m.role === "tool");
      expect(results).toHaveLength(3);
      expect(last.slice(0, history[2]?.length)).toEqual(history[2]);
      expect(JSON.stringify(last).split("unique-read-marker")).toHaveLength(2);
      const earlier = results[0]?.tool_call_id;
      expect(earlier).toBeTruthy();
      for (const item of results.slice(1))
        expect(decode(item.content ?? "")).toEqual({
          ok: true,
          output: { sameResultAsToolCall: earlier },
        });
      expect(
        events.some(
          (e) =>
            e.eventType === "LEASE_RENEWED" &&
            JSON.stringify(e.payload.contextMeter ?? {}).includes('"readReferences":2'),
        ),
      ).toBe(true);
    } else expect(projections.length).toBeGreaterThan(0);
    vi.restoreAllMocks();
  }
});

it("[input.policy] refuses unregistered sources and invalid limits without loading executable rules", async () => {
  const { work } = await setup();
  for (const value of [
    "sources: [network]",
    "sources: [logs, logs]",
    "min_repeat_chars: 0",
    "skill_catalog_tokens: 65536",
    "script: run",
  ]) {
    await writeFile(
      path.join(work, "scrapyard.manifest.yaml"),
      `context_management:\n  refinement:\n    ${value}\n`,
    );
    await expect(loadRuntimeManifestOverrides(work)).rejects.toThrow();
  }
});

it("retains multiline failure values and percentage evidence within bounded excerpts", () => {
  const memory = new ObservationMemory(() => ({
    uri: "evidence://example",
    digest: "fixture",
    chars: 3000,
  }));
  const note = (output: string) =>
    memory.note({
      name: "filesystem.read_file",
      callId: "fixture",
      arguments: { path: "fixture.ts" },
      ok: true,
      output,
    }).finding;
  const summary = note("Expected:\n  balance 707\nActual:\n  balance 777\nunrelated");
  expect(summary).toContain("balance 707");
  expect(summary).toContain("balance 777");
  expect(summary).not.toContain("unrelated");
  const coverage = "Coverage\n............. 87%\nDone";
  expect(
    cleanObservation({ name: "terminal.exec", callId: "1", ok: true, output: coverage }).output,
  ).toBe(coverage);
  const prefix = "x".repeat(129);
  for (const suffix of ["e\u0301", "e" + "\u0301".repeat(2000), "🦊", "👩‍💻"])
    expect(note(prefix + suffix + "end")).toBe(prefix);
  expect(note("Expected: " + "z".repeat(139) + "e\u0301")).not.toMatch(/e$/);
});

const diagnostics = [
  [
    "nested cause",
    "Error:\n  parser:\n    missing field\nother",
    "Error:\n  parser:\n    missing field",
  ],
  ["indented peers", "Error:\n  parser:\n  adjacent block", "Error:\n  parser:"],
  ["blank separator", "Expected:\n  \n    unrelated", "Expected:"],
  [
    "full width and CRLF",
    "失敗：\r\n\t編譯：\r\n\t\t找不到套件\r\n跳過",
    "失敗：\r\n\t編譯：\r\n\t\t找不到套件",
  ],
  ["exact boundary", "Error:\n  " + "x".repeat(141), "Error:\n  " + "x".repeat(141)],
  ["long value", "Error:\n  " + "x".repeat(500), "Error:\n  " + "x".repeat(141)],
  ["clipped grapheme", "Error:\n  " + "x".repeat(140) + "👩‍💻", "Error:\n  " + "x".repeat(140)],
  ["unrelated indentation", "Error occurred\n  not part of this message", "Error occurred"],
  [
    "two findings",
    "Expected:\n  value:\n    valid\nActual:\n  value:\n    invalid",
    "Expected:\n  value:\n    valid … Actual:\n  value:\n    invalid",
  ],
] as const;

it("[context.nested] preserves bounded diagnostics without joining neighboring lines", () => {
  for (const [name, output, expected] of diagnostics) {
    const obs = {
      name: "filesystem.read_file",
      callId: "sample",
      ok: true,
      arguments: { path: "example.log" },
      output,
    };
    const memory = new ObservationMemory(() => ({
      uri: "evidence://example",
      digest: "fixture",
      chars: output.length,
    }));
    expect(memory.note(obs).finding, name).toBe(expected);
    expect(memory.note(obs)).toBe(memory.note(obs));
    expect(obs.output).toBe(output);
    expect(new ObservationMemory(() => ({ unavailable: "blocked" })).note(obs).finding).toBe("");
  }
});
