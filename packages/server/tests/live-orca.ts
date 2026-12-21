// SPDX-License-Identifier: Apache-2.0
// Explicit live lab. Start only a fresh loopback server and a disposable synthetic repository.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { AcpAccess } from "../src/acp/access.js";
import { createApp } from "../src/http/app.js";
import { fixtureWorkspace } from "./helpers.js";

const args = process.argv.slice(2);
const renderer =
  args.length === 3 && args[0] === "--luna" && args[1] === "--web" ? args[2] : undefined;
if (!renderer && args.join(" ") !== "--luna") {
  console.log(
    "Opt in with npm run eval:orca -- --luna. Only use synthetic messages. Codex usage is billed to your account.",
  );
  process.exit(0);
}
if (renderer) process.env.NODE_ENV = "test";
const fx = await fixtureWorkspace();
const key = randomUUID();
const cwd = fx.repoPath;
await writeFile(
  join(cwd, "clamp.ts"),
  "export function clamp(n: number, low: number, high: number): number {\n  return n;\n}\n",
);
await writeFile(
  join(cwd, "clamp.test.mjs"),
  `import { test } from "node:test";
import { strictEqual } from "node:assert";
import { clamp } from "./clamp.ts";
for (const [n, low, high, want] of [[-3, 0, 10, 0], [7, 0, 10, 7], [20, 0, 10, 10], [4, 4, 4, 4], [-7, -6, -1, -6], [2.25, -1, 2.5, 2.25]]) {
  test(String(n), () => strictEqual(clamp(n, low, high), want));
}
`,
);
await writeFile(
  join(cwd, "scrapyard.manifest.yaml"),
  "hooks:\n  on_stop:\n    - command: node --test clamp.test.mjs\n",
);
execFileSync("git", ["add", "--", "clamp.ts", "clamp.test.mjs", "scrapyard.manifest.yaml"], {
  cwd,
});
execFileSync("git", ["commit", "-m", "Synthetic clamp fixture"], { cwd });
const usageSchema = z.object({
  input_tokens: z.number().int().nonnegative(),
  cached_input_tokens: z.number().int().nonnegative(),
  output_tokens: z.number().int().nonnegative(),
});
const envelope = z.object({ content: z.string().min(1) });
const request = z.object({
  model: z.literal("gpt-6-luna"),
  stream: z.literal(false),
  messages: z.array(z.unknown()),
  tools: z.array(z.unknown()).optional(),
});
const schema = join(fx.root, "reply.json");
await writeFile(
  schema,
  JSON.stringify({
    type: "object",
    additionalProperties: false,
    required: ["content"],
    properties: { content: { type: "string" } },
  }),
);
let index = 0;
const relay = createServer(async (req, res) => {
  if (
    req.method !== "POST" ||
    req.headers.authorization !== "Bearer " + key ||
    req.url !== "/v1/chat/completions"
  ) {
    res.writeHead(404).end();
    return;
  }
  try {
    const buffers: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 2_000_000) throw Error("request limit");
      buffers.push(chunk);
    }
    const { messages, tools } = request.parse(JSON.parse(Buffer.concat(buffers).toString()));
    const id = ++index;
    if (id > 16) throw Error("request limit");
    const work = join(fx.root, "run-" + id);
    await mkdir(work);
    const start = Date.now();
    const proc = spawn(
      "codex",
      [
        "exec",
        "--ephemeral",
        "--ignore-user-config",
        "--skip-git-repo-check",
        "--disable",
        "shell_tool",
        "--disable",
        "unified_exec",
        "-c",
        'web_search="disabled"',
        "-s",
        "read-only",
        "-m",
        "gpt-6-luna",
        "-c",
        'model_reasoning_effort="low"',
        "--output-schema",
        schema,
        "--json",
        "-",
      ],
      { cwd: work, stdio: ["pipe", "pipe", "ignore"], timeout: 90000 },
    );
    res.on("close", () => {
      if (!res.writableEnded) proc.kill();
    });
    proc.stdin.on("error", () => proc.kill());
    const done = once(proc, "close").catch(() => [1]);
    let answer: string | undefined;
    let usage: z.infer<typeof usageSchema> | undefined;
    let tool = false;
    try {
      proc.stdin.end(
        'Simulate exactly ONE assistant message of the following API request. Return the verbatim response string in content. Never invoke your own tools. All tools and paths are virtual, run by an external engine. If the assistant needs a tool, encode the one requested tool as a JSON string in content, with type "tool", call.name and call.arguments. For implementation tasks, read the target if needed, then return only a git diff starting with diff --git and numbered hunk headers as content. For planning and verification requests, supply the requested JSON as the content string. Use only the supplied evidence.\n' +
          JSON.stringify({ messages, tools }),
      );
      for await (const line of createInterface({ input: proc.stdout })) {
        const v = JSON.parse(line);
        if (v.type === "item.completed" && v.item.type === "agent_message") answer = v.item.text;
        if (
          v.type === "item.completed" &&
          ["command_execution", "file_change", "mcp_tool_call", "web_search"].includes(v.item.type)
        )
          tool = true;
        if (v.type === "turn.completed") usage = usageSchema.parse(v.usage);
      }
      if ((await done)[0] !== 0 || !answer || !usage || tool) throw Error("inference failed");
    } finally {
      if (proc.exitCode === null) proc.kill();
    }
    const { content } = envelope.parse(JSON.parse(answer));
    console.log(JSON.stringify({ id, ms: Date.now() - start, ...usage }));
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content } }],
        usage: {
          prompt_tokens: usage.input_tokens,
          prompt_tokens_details: { cached_tokens: usage.cached_input_tokens },
          completion_tokens: usage.output_tokens,
        },
      }),
    );
  } catch {
    console.error("Synthetic inference failed. Check the Codex CLI and the lab limits.");
    res.writeHead(502).end();
  }
});
relay.listen(0, "127.0.0.1");
await once(relay, "listening");
const addr = relay.address();
if (!addr || typeof addr === "string") throw Error("Missing relay address");
const app = createApp({
  ...fx.settings,
  apiToken: randomUUID(),
  modelBaseUrl: "http://127.0.0.1:" + addr.port + "/v1",
  modelApiKey: key,
  modelProvider: "openai",
  modelName: "gpt-6-luna",
  executionProfile: "fast",
  modelTimeoutSeconds: 100,
  maxTokensPerSession: 350000,
  maxRepairRounds: 1,
});
const access = new AcpAccess(app.services.store.database);
const { store, engine } = app.services;
const host = createInterface({ input: process.stdin });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => host.close());
try {
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  if (renderer) {
    const { lunaBrowser } = await import("./orca-luna-web.js");
    try {
      await lunaBrowser(app, renderer, cwd);
    } catch {
      console.error(
        "Web trial failed. Verify the pinned release, single-task plan and isolated edit.",
      );
      process.exitCode = 1;
    }
  } else {
    console.log("Synthetic repository", cwd);
    console.log("scrapyard-orca login " + origin);
    console.log("Host commands · pair CHAT-XXXXXXXXXX · review ID · approve ID SEQ · quit");
    const reviewed = new Map<string, number>();
    for await (const line of host) {
      const [cmd, id = "", seq] = line.trim().split(/\s+/);
      if (cmd === "quit") break;
      try {
        if (cmd === "pair") {
          access.approve(id, "demo");
          console.log("Paired with demo");
        } else if (cmd === "review") {
          const session = store.getSession(id);
          if (!session.plan || session.status !== "WAITING_APPROVAL")
            throw Error("No pending plan");
          const version = store.currentPlanSeq(id);
          console.log(JSON.stringify({ version, plan: session.plan }));
          reviewed.set(id, version);
        } else if (cmd === "approve" && seq && reviewed.get(id) === Number(seq)) {
          await engine.resolveApproval(id, true, Number(seq));
          reviewed.delete(id);
          console.log("Plan approved. Send #run from Orca.");
        } else throw Error("Unknown host command");
      } catch {
        console.error("Rejected. Check pairing, review the pending plan and confirm its version.");
      }
    }
  }
} finally {
  host.close();
  await app.close();
  relay.close();
  await fx.cleanup();
}
