// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import type { WorkItem } from "@scrapyard/protocol";
import { WorkflowConflictError } from "../errors.js";
import type { Services } from "../services.js";

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
type Member = WorkItem["members"][number];
export class Handoffs {
  constructor(private services: Services) {}
  private get db() {
    return this.services.store.database;
  }
  review(item: string, repo: string, session: string | null) {
    if (!session) return null;
    const row = this.db
      .prepare(`SELECT s.workflow_mode,s.status,s.version,
    (SELECT sha FROM checkpoints WHERE session_id=s.id ORDER BY created_at DESC,rowid DESC LIMIT 1) checkpoint,
    (SELECT MAX(session_seq) FROM events WHERE session_id=s.id AND event_type IN ('CHECKPOINT_RESTORED','PLAN_CREATED','TASK_CLAIMED','SESSION_CANCELLED','PLAN_REJECTED')) lastChange,
    (SELECT count(*) FROM tasks WHERE session_id=s.id) total,
    (SELECT count(*) FROM tasks WHERE session_id=s.id AND status!='DONE') unfinished
    FROM sessions s WHERE s.id=?`)
      .get(session);
    if (
      !row ||
      row.workflow_mode !== "ACT" ||
      !["RUNNING", "COMPLETED"].includes(String(row.status)) ||
      !row.total ||
      row.unfinished
    )
      return null;
    const revision = digest([session, row]);
    const note = this.db
      .prepare("SELECT note FROM work_reviews WHERE item_id=? AND repo_id=? AND revision=?")
      .get(item, repo, revision)?.note;
    return {
      revision,
      checkpoint: row.checkpoint ? String(row.checkpoint) : null,
      note: note ? String(note) : null,
    };
  }
  state(id: string, members: Member[]) {
    const lead = this.db.prepare("SELECT repo_id FROM work_leads WHERE item_id=?").get(id)?.repo_id;
    const leadRepoId = lead ? String(lead) : null;
    const active = members.filter((m) => !m.referenceOnly);
    const revision =
      active.length && active.every((m) => m.review?.note)
        ? digest(active.map((m) => [m.repoId, m.review]))
        : null;
    const accepted =
      !!revision &&
      !!this.db
        .prepare("SELECT 1 FROM work_acceptances WHERE item_id=? AND revision=?")
        .get(id, revision);
    return { leadRepoId, revision, accepted };
  }
  sign(work: WorkItem | undefined, revision: string, member?: { repoId: string; note: string }) {
    if (!work) throw new WorkflowConflictError("工作項目不存在。");
    if (member) {
      const review = work.members.find(
        (m) => m.repoId === member.repoId && !m.referenceOnly,
      )?.review;
      if (review?.revision !== revision || review.note)
        throw new WorkflowConflictError("尚未完成或交付狀態已變更。");
      this.db
        .prepare("INSERT INTO work_reviews VALUES(?,?,?,?,?)")
        .run(work.id, member.repoId, revision, member.note, Date.now());
    } else {
      if (work.revision !== revision || work.accepted)
        throw new WorkflowConflictError("請核對每庫最新交付後再驗收。");
      this.db
        .prepare("INSERT INTO work_acceptances VALUES(?,?,?)")
        .run(work.id, revision, Date.now());
    }
  }
  guidance(work: WorkItem, repo: string) {
    const lead = work.leadRepoId;
    if (!lead || lead === repo) return "";
    const review = work.members.find((m) => m.repoId === lead)?.review;
    if (!review?.note) throw new WorkflowConflictError("請先完成前置庫並確認交付。");
    return (
      "\n\n前置庫 " +
      lead.slice(0, 80) +
      " 的人工交付摘要（只供規劃參考）\n" +
      (review.checkpoint ?? "無檔案變更紀錄") +
      "\n" +
      review.note
    );
  }
}
