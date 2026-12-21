// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { orcaRelease, readRenderer } from "../apps/chat-ui/src/lib/server/orca.ts";

const [source, target] = process.argv.slice(2);
if (!source)
  throw new Error(
    "Provide the independent release directory and optional new deployment directory",
  );
const build = readRenderer(source);
if (target) {
  const dir = resolve(target);
  const checkout = resolve(".");
  if (dir === checkout || dir.startsWith(checkout + "/"))
    throw new Error("Install outside the Harness checkout");
  if (realpathSync(dirname(dir)) !== dirname(dir)) throw new Error("Install into a real directory");
  mkdirSync(dir, { mode: 0o755 });
  for (const [name, content] of Object.entries({
    "scrapyard-orca-web.js": build.script,
    LICENSE: build.license,
    "dependencies.md": build.dependencies,
  })) {
    writeFileSync(join(dir, name), content, { flag: "wx" });
  }
  readRenderer(dir);
}
console.log(orcaRelease.tag, target ? "installed" : "verified");
