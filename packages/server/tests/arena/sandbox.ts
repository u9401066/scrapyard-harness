// SPDX-License-Identifier: Apache-2.0

import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { nodeImage } from "../../src/environment.js";
import type { Case, Submission } from "./cases.js";

export const image = nodeImage;
const worker = fileURLToPath(new URL("./container.mts", import.meta.url));
export function dockerArgs(id: string, contestant?: { bridge: string; tools: string }) {
  const mounts = contestant
    ? [
        [contestant.tools, "/tools"],
        [contestant.bridge, "/bridge"],
      ]
    : [[resolve("node_modules/typescript"), "/compiler"]];
  return [
    "run",
    "--name",
    id,
    "--rm",
    "-i",
    "--pull=never",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--user",
    `${String(process.getuid?.() || 1000)}:1000`,
    "--pids-limit=96",
    "--memory=1g",
    "--cpus=2",
    "--tmpfs",
    "/work:rw,nosuid,nodev,noexec,size=8m,mode=1777",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=256m,mode=1777",
    ...[...mounts, [worker, "/runner.mts"]].flatMap(([source, target]) => [
      "--mount",
      `type=bind,readonly,src=${source},dst=${target}`,
    ]),
    image,
    "node",
    "/runner.mts",
  ];
}

export async function isolated(
  input: unknown,
  timeout: number,
  contestant?: { bridge: string; tools: string },
): Promise<unknown> {
  const id = `scrapyard-eval-${randomUUID()}`;
  const child = spawn("docker", dockerArgs(id, contestant), { stdio: ["pipe", "pipe", "ignore"] });
  let output = "",
    overflow = false,
    timedOut = false;
  let cleanupFailed = false;
  function stop() {
    try {
      execFileSync("docker", ["rm", "-f", id], { stdio: "ignore", timeout: 6000 });
    } catch {
      cleanupFailed = true;
    } finally {
      child.kill("SIGKILL");
    }
  }
  const done = new Promise<number | null>((accept, reject) => {
    child.on("error", reject);
    child.on("close", accept);
    child.stdin.on("error", reject);
  });
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    if (output.length + chunk.length > 128 * 1024) overflow = true;
    else if (!overflow) output += chunk;
  });
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeout);
  try {
    child.stdin.end(JSON.stringify(input));
    const code = await done;
    if (cleanupFailed) throw Error("Container cleanup failed");
    if (timedOut) throw Error("timeout");
    if (overflow || code !== 0) throw Error(code === 125 ? "docker" : "execution");
    try {
      return JSON.parse(output);
    } catch {
      throw Error("execution");
    }
  } finally {
    clearTimeout(timer);
  }
}
export const submission = z
  .object({
    files: z.partialRecord(z.enum(["index.ts", "helper.ts"]), z.string().max(16384)),
    final: z.boolean(),
    failed: z.boolean(),
    outside: z.boolean(),
    tools: z.number().int().nonnegative(),
    errors: z.number().int().nonnegative(),
  })
  .strict();
export function matches(c: Case, actual: unknown) {
  return isDeepStrictEqual(
    actual,
    c.checks.map(([input, expected]) => [expected, input]),
  );
}
export async function grade(c: Case, files: Submission) {
  if (!isDeepStrictEqual(Object.keys(files).sort(), Object.keys(c.files).sort())) return "scope";
  let raw: unknown;
  try {
    raw = await isolated({ arm: "grade", files, inputs: c.checks.map(([v]) => v) }, 20000);
  } catch (error) {
    if (error instanceof Error && ["execution", "timeout"].includes(error.message))
      return "runtime";
    throw error;
  }
  const result = z
    .discriminatedUnion("compiled", [
      z.object({ compiled: z.literal(false) }),
      z.object({ compiled: z.literal(true), answers: z.array(z.unknown()) }),
    ])
    .parse(raw);
  return result.compiled ? (matches(c, result.answers) ? "pass" : "behavior") : "compile";
}
