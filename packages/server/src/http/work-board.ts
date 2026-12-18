// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import {
  type ProjectOpen,
  type TaskSubmission,
  type WorkRequest,
  workBoardSchema,
  workProjectSchema,
  workRequestSchema,
} from "@scrapyard/protocol";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { WorkflowConflictError } from "../errors.js";
import type { Services } from "../services.js";
import { WorkEnvironments } from "./work-environments.js";

function conflict(message: string): never {
  throw new WorkflowConflictError(message);
}
export function registerWorkBoard(
  instance: FastifyInstance,
  services: Services,
  dataDir: string,
  checking: Set<string>,
  validate: (source: ProjectOpen) => Promise<void>,
  submit: (s: TaskSubmission) => Promise<{ id: string }>,
) {
  const db = services.store.database;
  const environments = new WorkEnvironments(db, services, dataDir, checking);
  const referenceOnly = (item: string, repo: string) =>
    !!db.prepare("SELECT 1 FROM work_references WHERE item_id=? AND repo_id=?").get(item, repo);
  const readProjects = () =>
    db
      .prepare("SELECT id,name,members FROM work_projects ORDER BY rowid DESC")
      .all()
      .map((p) =>
        workProjectSchema.parse({ id: p.id, name: p.name, repoIds: JSON.parse(String(p.members)) }),
      );
  function read() {
    const items = db
      .prepare(
        "SELECT id,project_id as projectId,objective,acceptance,created_at as createdAt FROM work_items ORDER BY rowid DESC",
      )
      .all();
    const links = db
      .prepare(
        "SELECT m.item_id,m.repo_id AS repoId,m.sha,m.base,s.session_id AS sessionId FROM work_members m LEFT JOIN workspace_submissions s USING(request_id) ORDER BY m.rowid",
      )
      .all();
    const grouped = new Map<string, object[]>();
    for (const { item_id, ...row } of links) {
      const key = String(item_id);
      const values = grouped.get(key) ?? [];
      values.push({
        ...row,
        referenceOnly: referenceOnly(key, String(row.repoId)),
        environments: environments.list(key, String(row.repoId)),
      });
      grouped.set(key, values);
    }
    return workBoardSchema.parse({
      projects: readProjects(),
      items: items.map((row) => ({ ...row, members: grouped.get(String(row.id)) ?? [] })),
    });
  }
  async function change(input: WorkRequest) {
    if (input.action === "read") return;
    if ("repoId" in input && referenceOnly(input.id, input.repoId))
      conflict("這個儲存庫僅供比對，不能在此工作執行。");
    if (input.action === "environment" || input.action === "verify") return environments.run(input);
    if (input.action === "project") {
      const existing = readProjects().find((p) => p.id === input.id);
      const { id, name, repoIds } = input;
      if (existing) {
        if (existing.name !== name || JSON.stringify(existing.repoIds) !== JSON.stringify(repoIds))
          conflict("建立專案的識別碼已被使用。");
        return;
      }
      const known = await services.registry.list();
      if (!repoIds.every((repo) => known.includes(repo))) conflict("請重新選擇已登錄的儲存庫。");
      db.prepare("INSERT INTO work_projects(id,name,members) VALUES(?,?,?)").run(
        id,
        name,
        JSON.stringify(repoIds),
      );
      return;
    }
    if (input.action === "create") {
      const { id, projectId, objective, acceptance, members } = input;
      const current = read().items.find((i) => i.id === id);
      if (current) {
        if (
          current.objective !== objective ||
          current.acceptance !== acceptance ||
          projectId !== current.projectId ||
          current.members.length !== members.length ||
          members.some(
            (m, i) =>
              m.repoId !== current.members[i]?.repoId ||
              m.base !== current.members[i]?.base ||
              !!m.referenceOnly !== current.members[i]?.referenceOnly ||
              m.sha !== current.members[i]?.sha,
          )
        )
          conflict("工作識別碼已存在，請重新整理。");
        return;
      }
      const project = readProjects().find((p) => p.id === projectId);
      if (!project || members.some((m) => !project.repoIds.includes(m.repoId)))
        conflict("只能加入專案內的儲存庫。");
      if (members.every((m) => m.referenceOnly)) conflict("至少需要一個可規劃的儲存庫。");
      for (const { sha, base, repoId } of members) await validate({ sha, base, repoId });
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare(
          "INSERT INTO work_items(id,project_id,objective,acceptance,created_at) VALUES(?,?,?,?,?)",
        ).run(id, projectId, objective, acceptance, Date.now());
        const insert = db.prepare(
          "INSERT INTO work_members(item_id,repo_id,base,sha,request_id) VALUES(?,?,?,?,?)",
        );
        for (const m of members) {
          insert.run(id, m.repoId, m.base, m.sha, randomUUID());
          if (m.referenceOnly)
            db.prepare("INSERT INTO work_references VALUES(?,?)").run(id, m.repoId);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return;
    }
    const row = db
      .prepare(
        "SELECT m.*,i.objective,i.acceptance FROM work_members m JOIN work_items i ON i.id=m.item_id WHERE m.item_id=? AND m.repo_id=?",
      )
      .get(input.id, input.repoId);
    if (!row) return conflict("找不到這個工作項目的儲存庫。");
    await submit({
      requestId: String(row.request_id),
      repoId: input.repoId,
      sha: String(row.sha),
      base: row.base === "head" ? "head" : "upstream",
      objective: String(row.objective) + "\n\n驗收條件\n" + String(row.acceptance),
    });
  }
  instance
    .withTypeProvider<ZodTypeProvider>()
    .post(
      "/v1/workspace/projects/work",
      { schema: { body: workRequestSchema } },
      async (req, reply) => {
        reply.header("cache-control", "private, no-store");
        await change(req.body);
        return read();
      },
    );
}
