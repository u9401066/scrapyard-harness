// SPDX-License-Identifier: Apache-2.0
import "./synthetic-directory.js";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { KernelTurn, ToolObservation } from "@scrapyard/kernel";
import { decode } from "@toon-format/toon";
import { expect, it, vi } from "vitest";
import { reviewChecks, reviewPatch } from "../src/agents/candidate-review.js";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import { compareFile, type StructuralDiffReport } from "../src/code-review/structural-diff.js";
import { createApp } from "../src/http/app.js";
import { buildStableMessages } from "../src/model/openai-agent.js";
import { createToonCodec } from "../src/plugins/agent-messages.js";
import { ToolPolicy } from "../src/policy.js";
import { FakePlanningModel, fixtureWorkspace, helloPatch } from "./helpers.js";

type Call = { system: string; artifacts: Record<string, unknown>; tools: string[] };
async function run(
  verdict: (call: Call, i: number) => Record<string, unknown> | Response,
  minimal = false,
) {
  const fx = await fixtureWorkspace();
  const app = createApp({ ...fx.settings, maxRepairRounds: 0 }, new FakePlanningModel());
  const { engine, multiAgent, store } = app.services;
  const calls: Call[] = [];
  const coder: Call[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const req = JSON.parse(String(init?.body));
    const data = decode(req.messages[1].content) as {
      role: string;
      artifacts: Record<string, unknown>;
    };
    const call = {
      system: req.messages[0].content,
      artifacts: data.artifacts,
      tools: (req.tools ?? []).map((t: { function: { name: string } }) => t.function.name),
    };
    if (data.role === "verifier") calls.push(call);
    if (data.role === "coder") coder.push(call);
    const artifact = data.role === "coder" ? { patch: helloPatch() } : verdict(call, calls.length);
    if (artifact instanceof Response) return artifact;
    return Response.json({
      choices: [
        { message: { content: JSON.stringify({ type: "final", content: "checked", artifact }) } },
      ],
      usage: { prompt_tokens: 11, completion_tokens: 7 },
    });
  });
  try {
    const s = await engine.createSession("demo");
    if (minimal)
      store.changeContext(s.id, {
        action: "set",
        version: 0,
        profile: "balanced",
        inherit: true,
        minimal: true,
      });
    await engine.generatePlan(s.id, "Update the greeting");
    await engine.resolveApproval(s.id, true, store.currentPlanSeq(s.id));
    const result = await multiAgent.executeReadyTasks(s.id, { profile: "fast" });
    const review = store
      .listEvents(s.id)
      .find((e) => e.eventType === "SUBAGENT_DISPATCHED" && e.payload.role === "verifier");
    const cost = review?.agentRunId ? store.getAgentRun(review.agentRunId).promptTokens : 0;
    expect(await readFile(join(fx.repoPath, "hello.txt"), "utf8")).toBe("hello\n");
    return {
      calls,
      coder,
      result,
      cost,
      content: await readFile(join(s.worktreePath, "hello.txt"), "utf8"),
    };
  } finally {
    spy.mockRestore();
    await app.close();
    await fx.cleanup();
  }
}

it("[toon.candidate] delivers the actual checkpoint patch in a single review without inviting repeated reads", async () => {
  const { calls, coder, result, content } = await run(({ artifacts, tools }) => ({
    approved: tools.length === 0 && String(artifacts.candidatePatch).includes("+scrapyard"),
    reason: "checked the supplied change",
  }));
  expect(calls).toHaveLength(1);
  expect(calls[0]?.tools).toEqual([]);
  expect(coder[0]?.artifacts.editGuidance).toContain("Do not replay a successful edit");
  expect(coder[0]?.artifacts).not.toHaveProperty("candidatePatch");
  expect(calls[0]?.artifacts).not.toHaveProperty("editGuidance");
  const a = calls[0]!.artifacts;
  expect(a.checkpointReview).toBe(true);
  expect(calls[0]!.system).toContain("This turn has no tools");
  expect(calls[0]!.system).not.toContain("unified Git diff");
  expect(a.candidatePatch).toContain("+++ b/hello.txt");
  expect(a.rawDiffFingerprint).toBe(
    createHash("sha256").update(String(a.candidatePatch)).digest("hex"),
  );
  expect(a.hookResults).toContainEqual({ kind: "hygiene", exitCode: 0, matched: true });
  expect(result.completedTaskIds).toHaveLength(1);
  expect(content).toBe("hello\nscrapyard\n");
});

it("reopens only the scoped inspector on an explicit request and accounts for both calls", async () => {
  const { calls, cost, result } = await run((_, i) =>
    i === 1 ? { needsInspection: true } : { approved: true, reason: "reviewed" },
  );
  expect(calls.map((c) => c.tools.length === 0)).toEqual([true, false]);
  expect(calls[1]?.tools).toContain("filesystem__read_file");
  expect(calls[1]?.tools).not.toContain("apply_patch");
  expect(calls[1]?.artifacts).not.toHaveProperty("checkpointReview");
  expect(cost).toBe(22);
  expect(result.completedTaskIds).toHaveLength(1);
});

it("retries a rejected checkpoint prompt without the optional patch and never repeats the edit", async () => {
  const { calls, content, result } = await run((_, i) =>
    i === 1
      ? Response.json({ error: { code: "context_length_exceeded" } }, { status: 400 })
      : { approved: true, reason: "checked" },
  );
  expect(calls).toHaveLength(2);
  expect(calls[1]?.artifacts).not.toHaveProperty("candidatePatch");
  expect(calls[1]?.tools).toContain("filesystem__read_file");
  expect(content).toBe("hello\nscrapyard\n");
  expect(result.completedTaskIds).toHaveLength(1);
});

it("preserves the standard scoped route when the recipe withholds Git tools", async () => {
  const { calls } = await run(() => ({ approved: true, reason: "checked" }), true);
  expect(calls[0]?.tools).toContain("filesystem__read_file");
  expect(calls[0]?.artifacts).not.toHaveProperty("candidatePatch");
});

it.each([
  { approved: false },
  { approved: true, failedChecks: ["assertion"] },
  { needsInspection: true, approved: true },
])("does not turn a rejection or contradictory verdict into approval %j", async (verdict) => {
  const { calls, result, content } = await run(() => verdict);
  expect(calls).toHaveLength(1);
  expect(result.completedTaskIds).toHaveLength(0);
  expect(content).toBe("hello\n");
});

it("does not broaden the verifier input to binary data, protected paths, partial hunks, oversized or mixed patches", () => {
  const report = {
    files: [compareFile("hello.txt", "hello\n", "hello\nscrapyard\n")],
  } as StructuralDiffReport;
  const patch = helloPatch().replace("--- a/", "index 1234567..9876543 100644\n--- a/");
  const policy = new ToolPolicy();
  expect(reviewPatch(patch, report, policy)).toBe(patch);
  for (const tool of ["git.diff", "filesystem.read_file"]) {
    for (const action of ["deny", "ask"] as const) {
      const restricted = new ToolPolicy([{ tool, action, pattern: "hello.txt" }]);
      expect(reviewPatch(patch, report, restricted)).toBeUndefined();
    }
  }
  for (const invalid of [
    patch + patch,
    patch.slice(0, -1),
    patch.replace("100644", "120000"),
    patch.replace("+scrapyard", "+API_KEY=placeholder"),
    patch.replace("+scrapyard", "+credential.json"),
    patch.replace("+scrapyard", "+" + "界".repeat(3000)),
    patch.replace("@@ -1 +1,2 @@", "GIT binary patch"),
  ])
    expect(reviewPatch(invalid, report, policy)).toBeUndefined();
  for (const name of [".env.local", "notes.pem", "../hello.txt", "folder/.git/config"]) {
    expect(
      reviewPatch(
        patch.replaceAll("hello.txt", name),
        {
          ...report,
          files: [compareFile(name, "a", "b")],
        },
        policy,
      ),
    ).toBeUndefined();
  }
});

it("rejects failed checks and keeps arguments and output out of the handoff", () => {
  const hook = {
    command: "custom check",
    matched: true,
    result: { argv: ["test"], exitCode: 0, timedOut: false, stdout: "private output", stderr: "" },
  };
  expect(reviewChecks([hook])).toEqual([{ kind: "project", matched: true, exitCode: 0 }]);
  for (const result of [
    null,
    { ...hook.result, timedOut: true },
    { ...hook.result, exitCode: 1 },
  ]) {
    expect(() => reviewChecks([{ ...hook, result }])).toThrow(/successful hooks/);
  }
});

it("shares only consistent project test counts and rejects a failure even with zero exit code", () => {
  const report =
    "private log\n# tests 6\n# suites 0\n# pass 5\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n# duration_ms 12.5\n";
  const check = (stdout: string, matched = true) =>
    reviewChecks([
      {
        command: "project hook",
        matched,
        result: { argv: ["test"], exitCode: 0, timedOut: false, stdout, stderr: "private" },
      },
    ]);
  expect(check(report)).toEqual([
    {
      kind: "project",
      matched: true,
      exitCode: 0,
      reportedTests: { total: 6, passed: 5, skipped: 1, todo: 0 },
    },
  ]);
  expect(check(report.replaceAll("#", "ℹ"))).toEqual(check(report));
  expect(check(report, false)[0]).not.toHaveProperty("reportedTests");
  expect(check(report.replace("tests 6", "tests 7"))[0]).not.toHaveProperty("reportedTests");
  expect(() => check(report.replace("fail 0", "fail 1").replace("pass 5", "pass 4"))).toThrow(
    /unsuccessful/,
  );
});

it("does not let repeated requests for inspection reset the review or grant approval", async () => {
  const { calls, result, cost, content } = await run(() => ({ needsInspection: true }));
  expect(calls).toHaveLength(2);
  expect(cost).toBe(22);
  expect(result.completedTaskIds).toHaveLength(0);
  expect(content).toBe("hello\n");
});

it("charges malformed decisions without offering tools or changing the checkpoint", async () => {
  const { calls, cost, result } = await run((_, i) =>
    i === 1
      ? Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  type: "tool",
                  call: { name: "apply_patch", arguments: {} },
                }),
              },
            },
          ],
          usage: { prompt_tokens: 9, completion_tokens: 2 },
        })
      : { approved: false, reason: "not enough evidence" },
  );
  expect(calls.map((c) => c.tools)).toEqual([[], []]);
  expect(calls[0]?.artifacts).toEqual(calls[1]?.artifacts);
  expect(cost).toBe(20);
  expect(result.completedTaskIds).toHaveLength(0);
});

it("guides a fast coder after one complete target read and leaves partial, recalled and steered turns intact", () => {
  const codec = createToonCodec();
  const def = new AgentDefinitionRegistry().forRole("coder");
  const read: ToolObservation = {
    callId: "read",
    name: "filesystem.read_file",
    arguments: { path: "hello.txt" },
    ok: true,
    output: "hello\n",
  };
  const view = (observation: ToolObservation, overrides: Partial<KernelTurn> = {}) =>
    buildStableMessages(
      def,
      {
        sessionId: "test",
        agentRunId: "role",
        systemPrompt: def.systemPrompt,
        objective: "Update hello.txt",
        artifacts: { editGuidance: "scope" },
        observations: [observation],
        ...overrides,
      },
      codec,
    );
  const hint = "The requested file is now available.";
  const messages = view(read);
  expect(messages.at(-1)?.content).toContain(hint);
  expect(messages.at(-2)).toEqual({
    role: "tool",
    tool_call_id: read.callId,
    content: codec.observation(read),
  });
  const numbered = {
    startLine: 1,
    endLine: 2,
    totalLines: 2,
    truncated: false,
    content: "1 hello",
  };
  expect(view({ ...read, output: numbered }).at(-1)?.content).toContain(hint);
  for (const turn of [
    view({ ...read, ok: false }),
    view({ ...read, output: { ...numbered, truncated: true } }),
    view({ ...read, output: { ...numbered, startLine: 2 } }),
    view({ ...read, output: "x".repeat(9000) }),
    view(
      { ...read, arguments: { path: "evidence://index" } },
      { objective: "inspect evidence://index" },
    ),
    view(read, { artifacts: {} }),
    view(read, { steering: ["pause"] }),
    view(read, { objective: "Update other.txt" }),
    view(read, { artifacts: { editGuidance: "scope", forceAnswerNow: true } }),
    view(read, { observations: [read, { ...read, callId: "again" }] }),
  ])
    expect(turn.some((m) => m.content?.includes(hint))).toBe(false);
});
