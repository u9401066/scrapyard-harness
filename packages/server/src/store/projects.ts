// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type EnvironmentCheck,
  environmentCheckSchema,
  type groupRequestSchema,
  type ProjectSyncReceipt,
  type ProjectSyncResult,
  projectGroupSchema,
} from "@scrapyard/protocol";
import type { z } from "zod";
import { WorkflowConflictError } from "../errors.js";

export class ProjectStore {
  constructor(private readonly db: DatabaseSync) {}
  recordCheck(repoId: string, check: EnvironmentCheck) {
    this.db
      .prepare("INSERT INTO project_check_log(repo_id,sha,receipt) VALUES(?,?,?)")
      .run(repoId, check.sha, JSON.stringify(environmentCheckSchema.parse(check)));
  }
  checks(repoId: string, head: string, remote: string | null) {
    const query = this.db.prepare(
      "SELECT receipt FROM project_check_log WHERE repo_id=? AND sha=? ORDER BY seq DESC LIMIT 2",
    );
    return [...new Set([head, remote])].flatMap((sha) =>
      sha
        ? query
            .all(repoId, sha)
            .map((r) => environmentCheckSchema.parse(JSON.parse(String(r.receipt))))
        : [],
    );
  }
  list() {
    return this.db
      .prepare("SELECT id,version,selection FROM project_groups ORDER BY rowid")
      .all()
      .map((row) =>
        projectGroupSchema.parse({
          ...JSON.parse(String(row.selection)),
          id: row.id,
          version: row.version,
        }),
      );
  }
  save(body: z.infer<typeof groupRequestSchema>) {
    const db = this.db;
    const conflict = new WorkflowConflictError("群組已由其他裝置修改，請重新掃描。");
    if ("remove" in body) {
      if (
        !db
          .prepare("DELETE FROM project_groups WHERE id=? AND version=?")
          .run(body.id, body.version).changes
      )
        throw conflict;
      return { removed: true };
    }
    const { name, repoIds, base, pins } = body;
    const selection = JSON.stringify({ name, repoIds, base, pins });
    if ("id" in body) {
      if (
        !db
          .prepare(
            "UPDATE project_groups SET version=version+1,selection=? WHERE id=? AND version=?",
          )
          .run(selection, body.id, body.version).changes
      )
        throw conflict;
      return { ...body, version: body.version + 1 };
    }
    const id = randomUUID();
    db.prepare("INSERT INTO project_groups(id,version,selection) VALUES(?,1,?)").run(id, selection);
    return { id, version: 1, ...body };
  }
  // Append a sanitized result per actual attempt, including failures before a retry.
  record(result: ProjectSyncResult, branch: string, upstream: string) {
    this.db
      .prepare(
        "INSERT INTO project_sync_log(repo_id,branch,upstream,ok,message,created_at) VALUES(?,?,?,?,?,?)",
      )
      .run(result.repoId, branch, upstream, Number(result.ok), result.message, Date.now());
  }
  latest(
    repoId: string,
    branch: string | null,
    upstream: string | null,
  ): ProjectSyncReceipt | null {
    if (!branch || !upstream) return null;
    const row = this.db
      .prepare(
        "SELECT ok,message,created_at FROM project_sync_log WHERE repo_id=? AND branch=? AND upstream=? ORDER BY seq DESC LIMIT 1",
      )
      .get(repoId, branch, upstream);
    return row
      ? { ok: row.ok === 1, message: String(row.message), at: Number(row.created_at) }
      : null;
  }
}
