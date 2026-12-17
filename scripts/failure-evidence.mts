// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type CheckAttempt = {
  command: "precommit" | "smoke" | "test:web:browser";
  stage: string;
  exitCode: number | null;
  targets: string[];
  diagnostic: string;
};
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

// Never save process output, paths supplied to the hook, or environment values.
// Only suite basenames, registered IDs and fixed stage labels are useful here.
export function saveCheckFailure(root: string, attempt: CheckAttempt) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const at = new Date().toISOString();
  const revision = git("rev-parse", "--verify", "HEAD").trim();
  const staged = git("diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "-z");
  const report = {
    at,
    revision,
    indexFingerprint: digest(staged),
    rerun: "npm run " + attempt.command,
    stage: attempt.stage,
    exitCode: attempt.exitCode,
    targets: attempt.targets.filter((target) => /^[\w.-]{1,100}$/.test(target)),
    diagnosticFingerprint: digest(attempt.diagnostic),
    codes: [
      ...new Set(
        attempt.diagnostic.match(
          /\b(?:TS\d{4,5}|ENOENT|EACCES|ERR_MODULE_NOT_FOUND|ETIMEDOUT|ECONNREFUSED)\b/g,
        ) ?? [],
      ),
    ].slice(0, 12),
  };
  let directory = root;
  for (const segment of ["data", "failures"]) {
    directory = join(directory, segment);
    const info = lstatSync(directory, { throwIfNoEntry: false });
    if (!info) mkdirSync(directory, { mode: 0o700 });
    else if (!info.isDirectory()) throw new Error("Expected a real evidence directory");
  }
  const file = join(directory, at.replaceAll(":", "-") + "-" + randomUUID() + ".json");
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return file;
}
