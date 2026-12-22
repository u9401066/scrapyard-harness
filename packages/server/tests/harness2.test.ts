// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ScrapyardClient } from "@scrapyard/client";
import { actRequestSchema, affectsWorkspaceControls } from "@scrapyard/protocol";
import { expect, it, onTestFinished, vi } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import type { HarnessTrial } from "../src/agents/harness2.js";
import { libraryKey, trialDefinition } from "../src/agents/harness2.js";
import { createApp } from "../src/http/app.js";
import { loadRuntimeManifestOverrides } from "../src/manifest-runtime.js";
import type { AgentModel } from "../src/model/types.js";
import {
  createPlan,
  FakeAgentModel,
  FakePlanningModel,
  fixtureWorkspace,
  helloPatch,
} from "./helpers.js";

it("[harness2.isolation] executes matched probes before promoting one verified successor through ACT", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp(fixture.settings, new FakePlanningModel(), new FakeAgentModel());
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const { engine, store } = app.services;
  const session = await engine.createSession("demo");
  expect((await app.inject({ method: "GET", url: "/monitor" })).body).toContain('value="harness2"');
  const act = (k: number) =>
    app.inject({
      method: "POST",
      url: "/v1/sessions/" + session.id + "/act",
      payload: { profile: "harness2", harness2: { mode: "parallel", k, seed: 3 } },
    });
  expect((await act(1)).statusCode).toBe(409);
  await engine.submitPlan(session.id, createPlan());
  await engine.resolveApproval(session.id, true, engine.store.currentPlanSeq(session.id));
  expect((await act(4)).statusCode).toBe(400);
  const response = await act(2);
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({
    profile: "harness2",
    candidatesTried: 8,
    blockedTaskIds: [],
  });
  const events = store.listEvents(session.id);
  const trials = events.filter((e) => e.eventType === "HARNESS2_TRIAL");
  expect(trials.map((t) => t.payload.phase).sort()).toEqual([
    "compose",
    "compose",
    "domain",
    "domain",
    "invariant",
    "invariant",
    "reference",
    "reference",
  ]);
  expect(new Set(trials.map((t) => t.payload.base))).toHaveLength(1);
  expect(new Set(trials.map((t) => t.agentRunId))).toHaveLength(8);
  for (const t of trials.filter((t) => t.payload.phase === "compose"))
    expect(t.payload.considered).toHaveLength(6);
  expect(events.find((e) => e.eventType === "HARNESS2_ADOPTED")?.payload.supported).toEqual([]);
  expect(events.filter((e) => e.eventType === "HARNESS2_ADOPTED")).toHaveLength(1);
  expect(await readFile(join(session.worktreePath, "hello.txt"), "utf8")).toBe(
    "hello\nscrapyard\n",
  );
  expect(await readFile(join(fixture.repoPath, "hello.txt"), "utf8")).toBe("hello\n");
  expect(
    (await readdir(fixture.settings.worktreeRoot)).filter((n) => n.includes("-candidate-")),
  ).toEqual([]);
});

async function approved(fixture: Awaited<ReturnType<typeof fixtureWorkspace>>, model: AgentModel) {
  const app = createApp(fixture.settings, new FakePlanningModel(), model);
  const { engine } = app.services;
  const session = await engine.createSession("demo");
  await engine.submitPlan(session.id, createPlan());
  await engine.resolveApproval(session.id, true, engine.store.currentPlanSeq(session.id));
  return { app, session };
}

function scripted(run: (spec: HarnessTrial) => Promise<string> | string): AgentModel {
  const fake = new FakeAgentModel();
  return {
    modelId: "test-harness2",
    async step(def, turn, tools) {
      if (def.role !== "coder") return fake.step(def, turn, tools);
      if (tools.length && tools.every((t) => t.readOnly) && !turn.observations.length) {
        return {
          step: {
            type: "tool",
            call: {
              id: randomUUID(),
              name: "filesystem.read_file",
              group: "filesystem",
              arguments: { path: "hello.txt" },
            },
          },
          promptTokens: 12,
          cachedTokens: 0,
          completionTokens: 2,
        };
      }
      const patch = await run(turn.artifacts.harness2 as HarnessTrial);
      return {
        step: {
          type: "final",
          content: patch,
          artifact: patch.startsWith("diff --git ") ? { patch } : null,
        },
        promptTokens: 30,
        cachedTokens: 0,
        completionTokens: 20,
      };
    },
  };
}

it("[harness2.library] chains rounds and restores only contrast-backed guidance across sessions", async () => {
  const fixture = await fixtureWorkspace();
  onTestFinished(fixture.cleanup);
  const seen: HarnessTrial[] = [];
  const model = scripted((spec) => {
    seen.push(spec);
    if (spec.phase === "reference" || (spec.phase === "domain" && spec.lane === 0))
      throw new Error("private case text");
    return helloPatch();
  });
  const first = await approved(fixture, model);
  const options = { profile: "harness2", harness2: { k: 2, mode: "sequential", seed: 0 } } as const;
  try {
    const result = await first.app.services.multiAgent.executeReadyTasks(first.session.id, options);
    expect(result.candidatesTried).toBe(8);
    expect(seen.map((s) => s.phase)).toEqual([
      "reference",
      "reference",
      "invariant",
      "domain",
      "compose",
      "invariant",
      "domain",
      "compose",
    ]);
    expect(seen[4]?.tactics).toEqual(["contract"]);
    expect(seen[5]?.history).toHaveLength(5);
    expect(seen[5]?.tactics[0]).toBe("contract");
    const events = first.app.services.store
      .listEvents(first.session.id)
      .filter((e) => e.eventType.startsWith("HARNESS2_"));
    expect(events.at(-1)?.payload).toMatchObject({ supported: ["contract"], prior: [] });
    expect(JSON.stringify(events)).not.toMatch(/private case text|hello.txt|diff --git/);
  } finally {
    await first.app.close();
  }
  const next: HarnessTrial[] = [];
  const second = await approved(
    fixture,
    scripted((spec) => {
      next.push(spec);
      return helloPatch();
    }),
  );
  try {
    const result = await second.app.services.multiAgent.executeReadyTasks(
      second.session.id,
      options,
    );
    expect(result.completedTaskIds).toHaveLength(1);
    expect(next[0]?.tactics).toEqual([]);
    expect(next[2]?.tactics).toEqual(["contract"]);
    const events = second.app.services.store.listEvents(second.session.id);
    expect(events.find((e) => e.eventType === "HARNESS2_ADOPTED")?.payload).toMatchObject({
      prior: ["contract"],
      supported: [],
    });
  } finally {
    await second.app.close();
  }
}, 20000);

it("[harness2.denied] keeps rejected compositions and interrupted probe patches out of the session", async () => {
  const fixture = await fixtureWorkspace();
  const { app, session } = await approved(
    fixture,
    scripted((spec) => (spec.phase === "compose" ? "no edit" : helloPatch())),
  );
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const { multiAgent, store, engine } = app.services;
  const outcome = await multiAgent.executeReadyTasks(session.id, { profile: "harness2" });
  expect(outcome.blockedTaskIds).toHaveLength(1);
  expect(outcome.candidatesTried).toBe(4);
  const events = store.listEvents(session.id);
  expect(events.filter((e) => e.eventType === "HARNESS2_TRIAL")).toHaveLength(4);
  expect(events.filter((e) => e.eventType === "HARNESS2_TRIAL").at(-1)?.payload).toMatchObject({
    outcome: "no-edit",
    approved: false,
  });
  expect(events.some((e) => e.eventType === "HARNESS2_ADOPTED")).toBe(false);
  store.appendEvent(session.id, store.getOrchestratorRunId(session.id), "TOOL_PROPOSED", {
    toolCallId: "interrupted-probe",
    patch: helloPatch(),
    worktreePath: "candidate",
  });
  expect(await engine.resume(session.id)).toBeNull();
  expect(await readFile(join(session.worktreePath, "hello.txt"), "utf8")).toBe("hello\n");
});

it("[harness2.stale] preserves edits made during probes and rejects stale promotion", async () => {
  const fixture = await fixtureWorkspace();
  let file = "";
  const { app, session } = await approved(
    fixture,
    scripted(async (spec) => {
      if (spec.phase === "compose") await writeFile(file, "belongs to the user\n");
      return helloPatch();
    }),
  );
  file = join(session.worktreePath, "other.txt");
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const result = await app.services.multiAgent.executeReadyTasks(session.id, {
    profile: "harness2",
  });
  expect(result.blockedTaskIds).toHaveLength(1);
  expect(await readFile(file, "utf8")).toBe("belongs to the user\n");
  expect(await readFile(join(session.worktreePath, "hello.txt"), "utf8")).toBe("hello\n");
  expect(
    app.services.store.listEvents(session.id).some((e) => e.eventType === "HARNESS2_ADOPTED"),
  ).toBe(false);
});

it("[harness2.boundaries] separates libraries and never grants unlisted or external tools", async () => {
  expect(
    actRequestSchema.parse({ profile: "harness2", harness2: { mode: "parallel" } }).harness2,
  ).toEqual({ mode: "parallel" });
  expect(actRequestSchema.safeParse({ profile: "fast", harness2: { k: 1 } }).success).toBe(false);
  const opts = { mode: "sequential", k: 1, seed: 0 } as const;
  const key = libraryKey("repo", "rename", ["model"], opts);
  for (const different of [
    libraryKey("other", "rename", ["model"], opts),
    libraryKey("repo", "testing", ["model"], opts),
    libraryKey("repo", "rename", ["other"], opts),
    libraryKey("repo", "rename", ["model"], { ...opts, k: 2 }),
    libraryKey("repo", "rename", ["model"], { ...opts, mode: "parallel" }),
    libraryKey("repo", "rename", ["model"], { ...opts, seed: 1 }),
  ])
    expect(different).not.toBe(key);
  const registry = new AgentDefinitionRegistry();
  for (const role of ["coder", "verifier"] as const) {
    const definition = registry.forRole(role);
    expect(trialDefinition({ ...definition, toolNames: [] }).toolNames).toEqual([]);
    expect(trialDefinition(definition).toolNames.join(",")).not.toMatch(
      /terminal|github|mcp|git\.|goals|skills/,
    );
  }
  const fixture = await fixtureWorkspace();
  onTestFinished(fixture.cleanup);
  const path = join(fixture.repoPath, "scrapyard.manifest.yaml");
  await writeFile(path, "meta_harness:\n  harness2: { k: 8 }\n");
  await expect(loadRuntimeManifestOverrides(fixture.repoPath)).rejects.toThrow();
  await writeFile(path, "meta_harness:\n  harness2: { mode: parallel, k: 2 }\n");
  expect((await loadRuntimeManifestOverrides(fixture.repoPath)).harness2).toEqual({
    mode: "parallel",
    k: 2,
    seed: 0,
  });
  await symlink(path, join(fixture.root, "scrapyard.manifest.yaml"));
  await expect(loadRuntimeManifestOverrides(fixture.root)).rejects.toThrow(/regular/);
});

it("[harness2.chat] accepts an explicit chat command only after approval and deduplicates delivery", async () => {
  const fixture = await fixtureWorkspace();
  const app = createApp(fixture.settings, new FakePlanningModel(), new FakeAgentModel());
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const { engine, store } = app.services;
  const session = await engine.createSession("demo");
  await engine.submitPlan(session.id, createPlan());
  const send = (content: string, messageId?: string) =>
    app.inject({
      method: "POST",
      url: "/v1/sessions/" + session.id + "/chat",
      payload: { content, ...(messageId ? { messageId } : {}) },
    });
  expect((await send("/harness2")).statusCode).toBe(409);
  expect(store.getSession(session.id).workflowMode).toBe("PLAN");
  await engine.resolveApproval(session.id, true, engine.store.currentPlanSeq(session.id));
  expect((await send("/harness2 parallel 9")).statusCode).toBe(409);
  const id = "480f8cc8-080a-4917-ac33-b32fd4e0030e";
  for (let i = 0; i < 2; i++) {
    const response = await send("/harness2 sequential 1", id);
    expect(response.statusCode).toBe(200);
    expect(response.json().content).toContain("Harness² 完成 1");
  }
  expect(store.listEvents(session.id).filter((e) => e.eventType === "HARNESS2_TRIAL")).toHaveLength(
    4,
  );
});

it("[harness2.diagnostics] rejects introduced TypeScript errors even if the model would approve them", async () => {
  const fixture = await fixtureWorkspace();
  const patch =
    "diff --git a/broken.ts b/broken.ts\nnew file mode 100644\n--- /dev/null\n+++ b/broken.ts\n@@ -0,0 +1 @@\n+export const broken: number = false;\n";
  const { app, session } = await approved(
    fixture,
    scripted(() => patch),
  );
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const result = await app.services.multiAgent.executeReadyTasks(session.id, {
    profile: "harness2",
  });
  expect(result.blockedTaskIds).toHaveLength(1);
  const trials = app.services.store
    .listEvents(session.id)
    .filter((e) => e.eventType === "HARNESS2_TRIAL");
  expect(trials.map((t) => t.payload.outcome)).toEqual(Array(4).fill("diagnostics"));
  expect(await readdir(session.worktreePath)).not.toContain("broken.ts");
}, 20000);

it("[harness2.cancel] records cancellation and cleans up the active comparison without promotion", async () => {
  const fixture = await fixtureWorkspace();
  let stop = () => {};
  const { app, session } = await approved(
    fixture,
    scripted(() => {
      stop();
      return helloPatch();
    }),
  );
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  stop = () => {
    app.services.multiAgent.cancel(session.id);
  };
  const result = await app.services.multiAgent.executeReadyTasks(session.id, {
    profile: "harness2",
  });
  expect(result.blockedTaskIds).toHaveLength(1);
  const events = app.services.store.listEvents(session.id);
  expect(
    events.filter((e) => e.eventType === "HARNESS2_TRIAL").map((e) => e.payload.outcome),
  ).toEqual(["cancelled"]);
  expect(events.some((e) => e.eventType === "HARNESS2_ADOPTED")).toBe(false);
  expect(
    (await readdir(fixture.settings.worktreeRoot)).filter((n) => n.includes("-candidate-")),
  ).toEqual([]);
  expect(await readFile(join(session.worktreePath, "hello.txt"), "utf8")).toBe("hello\n");
});

it("[harness2.tools] changes the tool surface for probes and rechecks the verified contract", async () => {
  const fixture = await fixtureWorkspace();
  const fake = new FakeAgentModel();
  const seen: string[][] = [];
  const model: AgentModel = {
    modelId: "test-model",
    async step(def, turn, tools) {
      const spec = turn.artifacts.harness2 as HarnessTrial | undefined;
      if (def.role === "coder" && spec?.phase === "invariant") {
        seen.push(tools.map((t) => t.name));
        if (!turn.observations.length)
          return {
            step: {
              type: "tool",
              call: {
                id: randomUUID(),
                group: "filesystem",
                name: "filesystem.read_file",
                arguments: { path: "hello.txt" },
              },
            },
            promptTokens: 10,
            cachedTokens: 0,
            completionTokens: 1,
          };
      }
      return fake.step(def, turn, tools);
    },
  };
  const { app, session } = await approved(fixture, model);
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const result = await app.services.multiAgent.executeReadyTasks(session.id, {
    profile: "harness2",
  });
  expect(result.completedTaskIds).toHaveLength(1);
  expect(seen[0]).toContain("filesystem.read_file");
  expect(seen[0]).not.toContain("apply_patch");
  expect(seen[1]).toContain("apply_patch");
  expect(seen.flat()).not.toContain("terminal.exec");
  const events = app.services.store.listEvents(session.id);
  expect(events.find((e) => e.eventType === "HARNESS2_ADOPTED")?.payload.supported).toEqual([]);
  const proposals = events.filter(
    (e) => e.eventType === "TOOL_PROPOSED" && e.payload.worktreePath === undefined,
  );
  expect(proposals).toHaveLength(1);
  expect(proposals[0]?.payload.verifiedTree).toMatch(/^[0-9a-f]+$/);
});

it("does not let an isolated edit replace the execution manifest", async () => {
  const fixture = await fixtureWorkspace();
  const patch =
    "diff --git a/scrapyard.manifest.yaml b/scrapyard.manifest.yaml\nnew file mode 100644\n--- /dev/null\n+++ b/scrapyard.manifest.yaml\n@@ -0,0 +1 @@\n+hooks: {}\n";
  const { app, session } = await approved(
    fixture,
    scripted(() => patch),
  );
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const result = await app.services.multiAgent.executeReadyTasks(session.id, {
    profile: "harness2",
  });
  expect(result.blockedTaskIds).toHaveLength(1);
  const events = app.services.store.listEvents(session.id);
  expect(events.some((e) => e.eventType === "TOOL_PROPOSED")).toBe(false);
  expect(events.some((e) => e.eventType === "HARNESS2_ADOPTED")).toBe(false);
  expect(await readdir(session.worktreePath)).not.toContain("scrapyard.manifest.yaml");
});

it("[harness2.recovery] accepts a recovered identical edit without learning and blocks a different regression", async () => {
  for (const same of [true, false]) {
    const fixture = await fixtureWorkspace();
    const fake = new FakeAgentModel();
    const model: AgentModel = {
      modelId: "recovery",
      async step(def, turn, tools, _signal, onRejected) {
        const spec = turn.artifacts.harness2 as HarnessTrial | undefined;
        if (spec?.phase === "compose") {
          onRejected?.({ kind: "invalid-response", attempt: 1, limit: 3 });
          if (!same) {
            const patch = helloPatch().replace("+scrapyard", "+different");
            return {
              step: { type: "final", content: patch, artifact: { patch } },
              promptTokens: 100,
              cachedTokens: 40,
              completionTokens: 25,
            };
          }
        }
        return fake.step(def, turn, tools);
      },
    };
    const { app, session } = await approved(fixture, model);
    try {
      const result = await app.services.multiAgent.executeReadyTasks(session.id, {
        profile: "harness2",
        harness2: { seed: 1 },
      });
      const events = app.services.store.listEvents(session.id);
      expect(events.filter((e) => e.eventType === "HARNESS2_TRIAL").at(-1)?.payload.failures).toBe(
        1,
      );
      expect(result.completedTaskIds).toHaveLength(same ? 1 : 0);
      const adopted = events.find((e) => e.eventType === "HARNESS2_ADOPTED");
      expect(app.services.store.refinementReport(session.id)?.comparison).toBe(
        same ? "more-failures" : null,
      );
      if (same) expect(adopted?.payload.supported).toEqual([]);
      else expect(adopted).toBeUndefined();
      expect(await readFile(join(session.worktreePath, "hello.txt"), "utf8")).toBe(
        same ? "hello\nscrapyard\n" : "hello\n",
      );
    } finally {
      await app.close();
      await fixture.cleanup();
    }
  }
}, 15000);

it("[harness2.review] respects both project grants without a callable Git tool", async () => {
  for (const permission of ["both", "git.diff", "filesystem.read_file"]) {
    const fx = await fixtureWorkspace();
    const real = new FakeAgentModel();
    const evidence: unknown[] = [];
    const offered: string[] = [];
    const agent: AgentModel = {
      modelId: "fixture",
      async step(def, turn, tools) {
        if (def.role === "verifier") {
          evidence.push(turn.artifacts.candidatePatch);
          offered.push(...tools.map((t) => t.name));
        }
        return real.step(def, turn, tools);
      },
    };
    const app = createApp(fx.settings, new FakePlanningModel(), agent);
    onTestFinished(async () => {
      await app.close();
      await fx.cleanup();
    });
    const { engine, store, multiAgent } = app.services;
    const s = await engine.createSession("demo");
    const dir = join(s.worktreePath, ".scrapyard", "agents");
    await mkdir(dir, { recursive: true });
    const project = await readFile(
      new URL("../../../.scrapyard/agents/verifier.md", import.meta.url),
      "utf8",
    );
    const profile =
      permission === "both"
        ? project
        : project.replace(
            permission === "git.diff" ? "  - filesystem.read_file" : "  - git.diff",
            "",
          );
    await writeFile(join(dir, "verifier.md"), profile);
    await engine.submitPlan(s.id, createPlan());
    await engine.resolveApproval(s.id, true, store.currentPlanSeq(s.id));
    const result = await multiAgent.executeReadyTasks(s.id, {
      profile: "harness2",
      harness2: { mode: "sequential", k: 1, seed: 401 },
    });
    expect(result.completedTaskIds).toHaveLength(1);
    expect(evidence.length).toBeGreaterThan(0);
    for (const value of evidence) {
      if (permission === "both") expect(value).toContain("diff --git a/hello.txt b/hello.txt");
      else expect(value).toBeUndefined();
    }
    expect(offered.some((name) => name.startsWith("git."))).toBe(false);
    expect(
      JSON.stringify(store.listEvents(s.id).filter((e) => e.eventType.startsWith("HARNESS2_"))),
    ).not.toContain("diff --git");
  }
}, 15000);

it("[harness2.report] returns only the current comparison, without private event fields or stale adoption", async () => {
  const fixture = await fixtureWorkspace();
  const { app, session } = await approved(fixture, new FakeAgentModel());
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const { store, multiAgent } = app.services;
  const client = new ScrapyardClient(await app.listen({ host: "127.0.0.1", port: 0 }));
  expect(await client.refinement(session.id)).toBeNull();
  await multiAgent.executeReadyTasks(session.id, {
    profile: "harness2",
    harness2: { mode: "parallel", k: 2, seed: 5 },
  });
  const report = await client.refinement(session.id);
  expect(report?.trials).toHaveLength(8);
  expect(report?.selectedLane).not.toBeNull();
  expect(report?.supported).toEqual([]);
  expect(report?.comparison).toBe("no-gain");
  const workbench = await app.inject({
    method: "GET",
    url: "/v1/sessions/" + session.id + "/workbench",
  });
  expect(workbench.json().refinement).toEqual(report);
  const sample = store.listEvents(session.id).find((e) => e.eventType === "HARNESS2_TRIAL")!;
  const parent = store.createAgentRun({
    sessionId: session.id,
    role: "orchestrator",
    modelId: "fixture",
  });
  const next = store.createAgentRun({
    sessionId: session.id,
    role: "coder",
    parentRunId: parent,
    modelId: "fixture",
  });
  store.appendEvent(session.id, next, "HARNESS2_TRIAL", {
    ...sample.payload,
    secret: "PRIVATE_FIELD",
    phase: "reference",
    outcome: "budget",
    approved: false,
  });
  const response = await app.inject({
    method: "GET",
    url: "/v1/sessions/" + session.id + "/refinement",
  });
  expect(response.body).not.toMatch(
    /PRIVATE_FIELD|digest|library|base|prompt|task|secret|sha|path/i,
  );
  expect(response.json()).toMatchObject({
    selectedLane: null,
    supported: [],
    trials: [{ phase: "reference", outcome: "budget" }],
  });
  expect(store.refinementReport((await app.services.engine.createSession("demo")).id)).toBeNull();
  expect(affectsWorkspaceControls("HARNESS2_TRIAL")).toBe(true);
  expect(affectsWorkspaceControls("HARNESS2_ADOPTED")).toBe(true);
});

it("[tools.replay] never re-applies a final text diff over a successful structured edit in fast mode", async () => {
  const fixture = await fixtureWorkspace();
  const fake = new FakeAgentModel();
  const model: AgentModel = {
    modelId: "replay",
    async step(def, turn, tools) {
      if (def.role !== "coder") return fake.step(def, turn, tools);
      if (!turn.observations.length)
        return {
          step: {
            type: "tool",
            call: {
              name: "apply_patch",
              id: randomUUID(),
              group: "filesystem",
              arguments: {
                filePath: "hello.txt",
                action: "update",
                patch: "<<<<<<< SEARCH\nhello\n=======\nhello\nscrapyard\n>>>>>>> REPLACE",
              },
            },
          },
          promptTokens: 5,
          cachedTokens: 0,
          completionTokens: 3,
        };
      const patch = helloPatch().replace("@@ -1 +1,2 @@", "@@ -1 +1,99 @@");
      return {
        step: { type: "final", artifact: { patch }, content: patch },
        promptTokens: 5,
        cachedTokens: 0,
        completionTokens: 2,
      };
    },
  };
  const { app, session } = await approved(fixture, model);
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const { multiAgent, store } = app.services;
  const result = await multiAgent.executeReadyTasks(session.id, { profile: "fast" });
  expect(result.completedTaskIds).toHaveLength(1);
  expect(result.repairRounds).toBe(0);
  expect(await readFile(join(session.worktreePath, "hello.txt"), "utf8")).toBe(
    "hello\nscrapyard\n",
  );
  expect(
    store
      .listEvents(session.id)
      .find((e) => e.eventType === "SUBAGENT_RESULT" && e.payload.role === "coder")?.payload
      .ignoredFinalPatch,
  ).toBe(true);
});

it("[git.commit] a failed review commit never reports the coder as successful", async () => {
  const fixture = await fixtureWorkspace();
  fixture.settings.maxRepairRounds = 0;
  const { app, session } = await approved(fixture, new FakeAgentModel());
  onTestFinished(async () => {
    await app.close();
    await fixture.cleanup();
  });
  const { store, multiAgent, backend } = app.services;
  const failure = vi
    .spyOn(backend, "commitWorktree")
    .mockRejectedValue(new Error("fixture rejected commit"));
  const result = await multiAgent.executeReadyTasks(session.id, { profile: "fast" });
  expect(failure).toHaveBeenCalledOnce();
  expect(result.completedTaskIds).toHaveLength(0);
  const receipts = store
    .listEvents(session.id)
    .filter((e) => e.eventType === "SUBAGENT_RESULT" && e.payload.role === "coder");
  expect(receipts.map((e) => e.payload.ok)).toEqual([false]);
  expect(await readFile(join(session.worktreePath, "hello.txt"), "utf8")).toBe("hello\n");
});
