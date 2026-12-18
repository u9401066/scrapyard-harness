// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from "node:sqlite";
import { type WorkEnvironment, type WorkRequest, workEnvironmentSchema } from "@scrapyard/protocol";
import { committedFiles, nodeImage, verifyNodeProject } from "../environment.js";
import { WorkflowConflictError } from "../errors.js";
import type { Services } from "../services.js";

type Operation = Extract<WorkRequest, { action: "environment" | "verify" }>;
export class WorkEnvironments {
  constructor(
    private db: DatabaseSync,
    private services: Services,
    private cacheDir: string,
    private active: Set<string>,
  ) {}
  list(itemId: string, repoId: string): WorkEnvironment[] {
    const rows = this.db
      .prepare(`SELECT e.version,e.recipe,e.image,e.seconds,
 (SELECT receipt FROM work_checks c WHERE c.item_id=e.item_id AND c.repo_id=e.repo_id AND c.version=e.version ORDER BY seq DESC LIMIT 1) receipt
 FROM work_environments e WHERE item_id=? AND repo_id=? ORDER BY version DESC`)
      .all(itemId, repoId);
    return rows.map((row) =>
      workEnvironmentSchema.parse({
        ...row,
        receipt: row.receipt ? JSON.parse(String(row.receipt)) : null,
      }),
    );
  }
  async run(input: Operation) {
    const { id, repoId, version } = input;
    const source = this.db
      .prepare("SELECT sha FROM work_members WHERE item_id=? AND repo_id=?")
      .get(id, repoId);
    if (!source) throw new WorkflowConflictError("找不到指定工作版本。");
    const current = this.list(id, repoId)[0];
    if (input.action === "environment") {
      if ((current?.version ?? 0) !== version)
        throw new WorkflowConflictError("設定已變更，請重新整理。");
      this.db
        .prepare(
          "INSERT INTO work_environments(item_id,repo_id,version,recipe,image,seconds) VALUES(?,?,?,?,?,?)",
        )
        .run(id, repoId, version + 1, input.recipe, nodeImage, input.seconds);
      return;
    }
    const profile = this.list(id, repoId).find((p) => p.version === version);
    if (!profile || profile.image !== nodeImage)
      throw new WorkflowConflictError("版本或映像已變動，請先儲存新版本。");
    if (this.active.has(repoId) || this.active.size >= 2)
      throw new WorkflowConflictError("已有驗證執行中，請稍後再試。");
    this.active.add(repoId);
    try {
      const sha = String(source.sha);
      const receipt = await verifyNodeProject(
        async () => committedFiles(await this.services.registry.resolve(repoId), sha),
        { sha, cacheDir: this.cacheDir, downloads: input.downloads, profile },
      );
      this.db
        .prepare("INSERT INTO work_checks(item_id,repo_id,version,receipt) VALUES(?,?,?,?)")
        .run(id, repoId, version, JSON.stringify(receipt));
    } finally {
      this.active.delete(repoId);
    }
  }
}
