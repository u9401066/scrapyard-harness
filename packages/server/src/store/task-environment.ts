// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from "node:sqlite";
import { type Session, workEnvironmentSchema } from "@scrapyard/protocol";
import { nodeImage } from "../environment.js";

// Only the latest recipe for this exact submission counts. A project can
// contain multiple work items and several revisions of the very same repo.
export async function taskEnvironment(
  db: DatabaseSync,
  session: Pick<Session, "id" | "repoId">,
  head: () => Promise<string>,
) {
  const row = db
    .prepare(
      "SELECT m.sha, e.version, e.image, e.recipe, e.seconds, " +
        "(SELECT receipt FROM work_checks c WHERE c.item_id=e.item_id AND c.repo_id=e.repo_id AND c.version=e.version ORDER BY seq DESC LIMIT 1) receipt " +
        "FROM workspace_submissions s JOIN work_members m USING(request_id) JOIN work_environments e USING(item_id,repo_id) " +
        "WHERE s.session_id=? AND m.repo_id=? ORDER BY e.version DESC LIMIT 1",
    )
    .get(session.id, session.repoId);
  if (!row) return;
  const { sha, ...data } = row;
  const env = workEnvironmentSchema.parse({
    ...data,
    receipt: data.receipt ? JSON.parse(String(data.receipt)) : null,
  });
  if (env.image !== nodeImage) return "stale";
  if (!env.receipt) return "unchecked";
  if (env.receipt.sha !== sha || env.receipt.image !== env.image || (await head()) !== sha)
    return "stale";
  return env.receipt.stage === "passed" ? "baseline-passed" : "baseline-failed";
}
