// SPDX-License-Identifier: Apache-2.0
// Explicit live lab. Start only a fresh loopback server and a disposable synthetic repository.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { AcpAccess } from "../src/acp/access.js";
import { createApp } from "../src/http/app.js";
import { validModelUrl } from "../src/local-network.js";
import { fixtureWorkspace } from "./helpers.js";

const args = process.argv.slice(2);
const renderer =
  args.length === 3 && args[0] === "--local" && args[1] === "--web" ? args[2] : undefined;
if (!renderer && args.join(" ") !== "--local") {
  throw Error("Orca experiments require --local with EVAL_BASE and EVAL_MODEL");
}
const base = process.env.EVAL_BASE;
const name = process.env.EVAL_MODEL;
if (
  !base ||
  !validModelUrl(base) ||
  new URL(base).pathname !== "/v1" ||
  !name ||
  !/^[\w.][\w./:+-]{0,199}$/.test(name)
)
  throw Error("A local EVAL_BASE ending in /v1 and EVAL_MODEL are required");
if (renderer) process.env.NODE_ENV = "test";
const fx = await fixtureWorkspace();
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
const app = createApp({
  ...fx.settings,
  apiToken: randomUUID(),
  modelBaseUrl: base,
  modelProvider: "openai",
  modelName: name,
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
    const { localBrowser } = await import("./orca-local-web.js");
    try {
      await localBrowser(app, renderer, cwd);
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
  await fx.cleanup();
}
