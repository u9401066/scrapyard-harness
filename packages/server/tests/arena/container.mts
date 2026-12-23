// SPDX-License-Identifier: Apache-2.0
// Standalone entrypoint mounted read-only. No answers, host settings or other checkout files.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { createInterface } from "node:readline";

import { fileURLToPath } from "node:url";

export function eventsFor(pi: boolean) {
  let final = false,
    failed = false,
    tools = 0,
    errors = 0;
  function accept(line: string) {
    let e: {
      type: string;
      isError?: boolean;
      message?: {
        role: string;
        stopReason: string;
        content?: Array<{ type: string; text?: string }>;
      };
      part?: { state?: { status: string }; reason?: string };
    };
    try {
      e = JSON.parse(line);
    } catch {
      failed = true;
      return;
    }
    if (e.type === "error") failed = true;
    if (pi) {
      if (e.type === "tool_execution_end") {
        tools++;
        if (e.isError) errors++;
      }
      if (e.type === "message_end" && e.message?.role === "assistant") {
        final =
          e.message.stopReason === "stop" &&
          e.message.content?.some(
            (c: { type: string; text?: string }) => c.type === "text" && c.text?.trim(),
          ) === true;
        if (e.message.stopReason === "error") failed = true;
      }
    } else {
      if (e.type === "tool_use") {
        tools++;
        if (e.part?.state?.status === "error") errors++;
      }
      if (e.type === "step_finish") final = e.part?.reason === "stop";
    }
  }

  return { accept, summary: () => ({ final, failed, tools, errors }) };
}

async function run() {
  process.chdir("/work");
  const input = JSON.parse(readFileSync(0, "utf8"));
  const names = Object.keys(input.files);
  for (const name of names) {
    if (!/^(index|helper)\.ts$/.test(name)) throw Error("Invalid file name");
    writeFileSync(name, input.files[name], { flag: "wx" });
  }

  if (input.arm === "grade") {
    const result = spawnSync(
      process.execPath,
      [
        "/compiler/lib/tsc.js",
        "--strict",
        "--skipLibCheck",
        "--target",
        "es2022",
        "--module",
        "commonjs",
        "--outDir",
        "/tmp/out",
        ...names,
      ],
      { stdio: "ignore", timeout: 12000 },
    );
    if (result.error || result.signal) throw Error("Compiler unavailable");
    if (result.status !== 0) {
      console.log(JSON.stringify({ compiled: false }));
      process.exit(0);
    }
    // Run untrusted compiled code only in this disposable networkless container.
    const { createRequire } = await import("node:module");
    const { solve } = createRequire(import.meta.url)("/tmp/out/index.js");
    const answers = input.inputs.map((value: unknown) => [solve(value), value]);
    console.log(JSON.stringify({ compiled: true, answers }));
    process.exit(0);
  }

  const listener = createServer((client) => {
    const peer = connect("/bridge/model.sock");
    peer.on("error", () => client.destroy());
    client.on("error", () => peer.destroy());
    client.on("close", () => peer.destroy());
    peer.on("close", () => client.destroy());
    client.pipe(peer).pipe(client);
  });
  listener.listen(8989, "127.0.0.1");
  await once(listener, "listening");
  const baseURL = "http://127.0.0.1:8989/v1";
  const env = {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: "/tmp/home",
    LANG: "C.UTF-8",
    NO_COLOR: "1",
  };
  mkdirSync(env.HOME, { recursive: true });
  const pi = input.arm === "pi";
  const piDir = "/tmp/home/pi";
  if (pi) {
    mkdirSync(piDir);
    writeFileSync(
      `${piDir}/models.json`,
      JSON.stringify({
        providers: {
          local: {
            baseUrl: baseURL,
            api: "openai-completions",
            apiKey: "local-only",
            models: [
              {
                id: "bench",
                name: "bench",
                contextWindow: 32768,
                maxTokens: 1024,
                reasoning: false,
              },
            ],
          },
        },
      }),
    );
  }
  const config = {
    enabled_providers: ["local"],
    model: "local/bench",
    small_model: "local/bench",
    share: "disabled",
    autoupdate: false,
    provider: {
      local: {
        npm: "@ai-sdk/openai-compatible",
        name: "Local",
        options: { baseURL, apiKey: "local-only" },
        models: { bench: { name: "bench", limit: { context: 32768, output: 1024 } } },
      },
    },
    permission: { "*": "deny", read: "allow", edit: "allow", external_directory: "deny" },
  };
  const proc = pi
    ? spawn(
        process.execPath,
        [
          "/tools/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
          "--mode",
          "json",
          "-p",
          "--no-session",
          "--no-extensions",
          "--no-skills",
          "--tools",
          "read,edit,write",
          "--provider",
          "local",
          "--model",
          "bench",
          "--thinking",
          "off",
          input.objective,
        ],
        {
          env: { ...env, PI_CODING_AGENT_DIR: piDir, PI_SKIP_VERSION_CHECK: "1", PI_OFFLINE: "1" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      )
    : spawn(
        "/tools/opencode-linux-x64/bin/opencode",
        ["run", "--pure", "--format", "json", "-m", "local/bench", input.objective],
        {
          env: {
            ...env,
            OPENCODE_DISABLE_MODELS_FETCH: "true",
            OPENCODE_DISABLE_AUTOUPDATE: "true",
            OPENCODE_DISABLE_LSP_DOWNLOAD: "true",
            OPENCODE_DISABLE_DEFAULT_PLUGINS: "true",
            OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
  const events = eventsFor(pi);
  proc.stderr.resume();
  const closed = once(proc, "close");
  for await (const line of createInterface({ input: proc.stdout })) events.accept(line);
  const { final, failed, tools, errors } = events.summary();
  const [status] = await closed;
  const files: Record<string, string> = {};
  let outside = readdirSync(".").some((f) => !names.includes(f));
  for (const name of names) {
    const st = lstatSync(name, { throwIfNoEntry: false });
    if (!st?.isFile() || st.nlink !== 1 || st.size > 16384) {
      outside = true;
      continue;
    }
    files[name] = readFileSync(name, "utf8");
  }
  console.log(
    JSON.stringify({
      files,
      outside,
      final: status === 0 && !failed && final,
      failed: status !== 0 || failed,
      tools,
      errors,
    }),
  );
  listener.close();
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await run();
