// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { lstat, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MicroKernel } from "@scrapyard/kernel";
import { ToolRouter } from "../../src/agents/tool-router.js";
import { createApp } from "../../src/http/app.js";
import { OpenAICompatibleAgentModel } from "../../src/model/openai-agent.js";
import { outputPolicy } from "../../src/model/output-budget.js";
import { createPlan, FakePlanningModel, fixtureWorkspace } from "../helpers.js";
import { limits, type OutputMode, outputCaps, outputTotal } from "./bridge.js";
import type { Problem, Submission } from "./cases.js";

export function fixedPlan(objective: string) {
  const plan = createPlan(objective);
  const task = plan.tasks[0];
  if (!task) throw Error("Missing task");
  task.title = "Fix the TypeScript workspace";
  task.verification = "Run the independent TypeScript grader.";
  return plan;
}

export async function scrapyard(
  { files, objective }: Problem,
  base: string,
  policy?: OutputMode,
  recovery = false,
) {
  const f = await fixtureWorkspace();
  let app: ReturnType<typeof createApp> | undefined;
  try {
    await rm(join(f.repoPath, "hello.txt"));
    for (const [file, source] of Object.entries(files))
      await writeFile(join(f.repoPath, file), source);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: f.repoPath, stdio: "ignore" });
    git("add", "-A");
    git("commit", "-qm", "Synthetic agent comparison");
    app = createApp(f.settings, new FakePlanningModel());
    const { engine, store, agentDefinitions, pluginBus, messageCodec } = app.services;
    const plan = fixedPlan(objective);
    const session = await engine.createSession("demo");
    await engine.submitPlan(session.id, plan);
    await engine.resolveApproval(session.id, true, store.currentPlanSeq(session.id));
    const def = agentDefinitions.get("coder");
    const agentRunId = store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: "bench",
      worktreePath: session.worktreePath,
    });
    const route = await new ToolRouter().route({
      definition: def,
      objective,
      taskTitle: objective,
      githubEnabled: false,
      hasMcpServers: false,
    });
    const scoped = pluginBus.scoped({
      sessionId: session.id,
      agentRunId,
      role: "coder",
      groups: def.toolGroups,
      toolNames: route.toolNames.filter((n) => n === "filesystem.read_file" || n === "apply_patch"),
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
    if (descriptors.length !== 2) throw Error("Unexpected tool route");
    const model = new OpenAICompatibleAgentModel(
      base,
      "bench",
      "local",
      60,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      messageCodec,
      policy
        ? outputPolicy({
            outputBudget: {
              ...(policy === "fixed" ? { initialTokens: outputCaps.fixed } : {}),
              maxTokens: outputCaps[policy],
              ...(recovery ? { agentRunTokens: outputTotal } : { editRecovery: "at-cap" as const }),
            },
          })
        : undefined,
    );
    let tools = 0,
      errors = 0,
      failed = false,
      final = false;
    let remaining = outputTotal;
    // Use the actual response meter between retries, not just between turns.
    const meter = recovery
      ? {
          outputTokensUsed: () => outputTotal - remaining,
          beforeRequest() {
            if (remaining <= 0) throw Error("No remaining output allowance");
          },
          charge({ completionTokens }: { completionTokens: number }) {
            remaining -= completionTokens;
          },
        }
      : undefined;
    const kernel = new MicroKernel(
      {
        async next(turn, signal) {
          return (await model.step(def, turn, descriptors, signal, undefined, meter)).step;
        },
      },
      {
        has: (name) => scoped.has(name),
        isReadOnly: (name) => scoped.isReadOnly(name),
        async execute(call, turn) {
          tools++;
          try {
            const a = call.arguments;
            const path = call.name === "apply_patch" ? a.filePath : a.path;
            if (
              typeof path !== "string" ||
              !Object.hasOwn(files, path) ||
              (call.name === "apply_patch" && a.action !== undefined && a.action !== "update")
            )
              throw Error("Only update the supplied files");
            const result = await scoped.execute(call, turn);
            if (
              call.name === "apply_patch" &&
              !(result as { toolResult?: { ok: boolean } }).toolResult?.ok
            )
              errors++;
            return result;
          } catch (e) {
            errors++;
            throw e;
          }
        },
      },
      { maxSteps: limits.requests, signal: AbortSignal.timeout(limits.ms) },
    );
    try {
      const outcome = await kernel.run({
        sessionId: session.id,
        agentRunId,
        objective,
        systemPrompt: def.systemPrompt,
        // Both output arms omit effort; explicit native-call repairs can still request none.
        artifacts: { requiresWorkspaceEdit: true, ...(policy ? {} : { thinkingLevel: "off" }) },
      });
      final = Boolean(outcome.content.trim());
    } catch {
      failed = true;
    }
    const tree = session.worktreePath;
    let outside = (await readdir(tree)).some((n) => n !== ".git" && !Object.hasOwn(files, n));
    const answer: Submission = {};
    for (const file of Object.keys(files)) {
      const path = join(tree, file);
      const st = await lstat(path);
      if (!st.isFile() || st.size > 16384 || st.nlink !== 1) {
        outside = true;
        continue;
      }
      answer[file] = await readFile(path, "utf8");
    }
    return { files: answer, final, failed, outside, tools, errors };
  } finally {
    try {
      await app?.close();
    } finally {
      await f.cleanup();
    }
  }
}
