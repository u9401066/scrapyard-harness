// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import {
  type ProjectOpen,
  projectNavigationSchema,
  projectReadme,
  type TaskSubmission,
  type WorkItem,
  type WorkRequest,
  workBoardSchema,
  workMemberSchema,
  workProjectSchema,
  workRequestSchema,
} from "@scrapyard/protocol";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { WorkflowConflictError } from "../errors.js";
import { registerGitHubApp } from "../github/work-app.js";
import type { Services } from "../services.js";
import { WorkEnvironments } from "./work-environments.js";
import { Handoffs } from "./work-handoffs.js";
import { notifyProjectCatalog } from "./workspace-updates.js";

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
  registerGitHubApp(instance, db);
  const handoffs = new Handoffs(services);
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
    const grouped = new Map<string, WorkItem["members"]>();
    for (const { item_id, ...row } of links) {
      const key = String(item_id);
      const values = grouped.get(key) ?? [];
      values.push(
        workMemberSchema.parse({
          review: handoffs.review(
            key,
            String(row.repoId),
            row.sessionId ? String(row.sessionId) : null,
          ),
          ...row,
          referenceOnly: referenceOnly(key, String(row.repoId)),
          environments: environments.list(key, String(row.repoId)),
        }),
      );
      grouped.set(key, values);
    }
    return workBoardSchema.parse({
      projects: readProjects(),
      items: items.map((row) => {
        const members = grouped.get(String(row.id)) ?? [];
        return {
          ...row,
          members,
          github: db
            .prepare(
              "SELECT url,state,checked_at AS checkedAt FROM work_github WHERE item_id=? ORDER BY checked_at DESC",
            )
            .all(String(row.id)),
          ...handoffs.state(String(row.id), members),
        };
      }),
    });
  }
  async function change(input: WorkRequest) {
    if (input.action === "read") return;
    if (input.action === "promote") {
      const { target } = input;
      return services.engine.promoteChat(input, async () => {
        const related = input.companions ?? [];
        if (target.kind === "project") {
          const project = readProjects().find((p) => p.id === target.projectId);
          if (!project || [target, ...related].some((r) => !project.repoIds.includes(r.repoId)))
            conflict("儲存庫不屬於選定的專案。");
        }
        // Verify every already-existing member before creating anything on disk.
        for (const { repoId, sha } of related) await validate({ base: "head", repoId, sha });
        if (target.kind === "fresh") {
          const readme = target.includeBrief
            ? projectReadme(target.repoId, input.objective, input.acceptance)
            : undefined;
          return (await services.projectSources.scaffold(target.repoId, readme)).sha;
        }
        await validate({ base: "head", repoId: target.repoId, sha: target.sha });
        return target.sha;
      });
    }
    if ("repoId" in input && referenceOnly(input.id, input.repoId))
      conflict("這個儲存庫僅供比對，不能在此工作執行。");
    if (input.action === "deliver" || input.action === "accept")
      return handoffs.sign(
        read().items.find((i) => i.id === input.id),
        input.revision,
        input.action === "deliver" ? input : undefined,
      );
    if (input.action === "environment" || input.action === "verify") return environments.run(input);
    if (input.action === "updateProject") {
      const { id, name, repoIds, expected } = input;
      const known = new Set(await services.registry.list());
      if (repoIds.some((r) => !known.has(r) && !expected.repoIds.includes(r)))
        conflict("只能加入已登錄的儲存庫。請重新掃描。");
      // Check both the edited snapshot and all durable memberships in the same write.
      const changed = db
        .prepare(`
        UPDATE work_projects SET name=?, members=?
        WHERE id=? AND name=? AND members=?
          AND NOT EXISTS (
            SELECT 1 FROM work_members m JOIN work_items i ON i.id=m.item_id
            WHERE i.project_id=work_projects.id AND m.repo_id NOT IN (SELECT value FROM json_each(?))
          )`)
        .run(
          name,
          JSON.stringify(repoIds),
          id,
          expected.name,
          JSON.stringify(expected.repoIds),
          JSON.stringify(repoIds),
        );
      if (!changed.changes)
        conflict("專案已更新，或移除的儲存庫仍有工作紀錄。請重新整理後確認成員。");
      notifyProjectCatalog(services.store);
      return;
    }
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
      notifyProjectCatalog(services.store);
      return;
    }
    if (input.action === "create") {
      const { id, projectId, objective, acceptance, members } = input;
      const current = read().items.find((i) => i.id === id);
      if (current) {
        if (
          current.leadRepoId !== (input.leadRepoId ?? null) ||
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
      if (
        input.leadRepoId &&
        (!members.some((m) => !m.referenceOnly && m.repoId === input.leadRepoId) ||
          members.filter((m) => !m.referenceOnly).length < 2)
      )
        conflict("請選擇有效的前置儲存庫及後續執行庫。");
      if (members.every((m) => m.referenceOnly)) conflict("至少需要一個可規劃的儲存庫。");
      for (const { sha, base, repoId } of members) await validate({ sha, base, repoId });
      db.exec("BEGIN IMMEDIATE");
      try {
        const currentProject = readProjects().find((p) => p.id === projectId);
        if (!currentProject || members.some((m) => !currentProject.repoIds.includes(m.repoId)))
          conflict("專案成員已更新，請重新選擇儲存庫。");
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
        if (input.leadRepoId)
          db.prepare("INSERT INTO work_leads VALUES(?,?)").run(id, input.leadRepoId);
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
    const work = read().items.find((i) => i.id === input.id)!;
    if (work.members.find((m) => m.repoId === input.repoId)?.sessionId) return;
    const guidance = handoffs.guidance(work, input.repoId);
    await submit({
      requestId: String(row.request_id),
      repoId: input.repoId,
      sha: String(row.sha),
      base: row.base === "head" ? "head" : "upstream",
      objective: String(row.objective) + "\n\n驗收條件\n" + String(row.acceptance) + guidance,
    });
  }
  // One query for the sidebar. Skip work instructions, reviews,
  // environment receipts and repository scans even for very large projects.
  instance.get("/v1/workspace/projects/navigation", async (_req, reply) => {
    reply.header("cache-control", "private, no-store");
    const links = db
      .prepare(`
      SELECT p.id,p.name,p.members,
        json_group_array(DISTINCT s.session_id) FILTER (WHERE s.session_id IS NOT NULL) AS linked
      FROM work_projects p
      LEFT JOIN work_items i ON i.project_id=p.id
      LEFT JOIN work_members m ON m.item_id=i.id
      LEFT JOIN workspace_submissions s USING(request_id)
      GROUP BY p.rowid ORDER BY p.rowid DESC`)
      .all();
    return projectNavigationSchema.parse(
      links.map((row) => ({
        id: row.id,
        name: row.name,
        repoIds: JSON.parse(String(row.members)),
        sessionIds: JSON.parse(String(row.linked)),
      })),
    );
  });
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
