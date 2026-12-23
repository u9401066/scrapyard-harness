// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import {
  environmentRequestSchema,
  githubProjectSchema,
  gitlabProjectSchema,
  groupRequestSchema,
  type ProjectCatalog,
  type ProjectOpen,
  type ProjectStatus,
  type ProjectSyncResult,
  projectOpenSchema,
  projectSourceSchema,
  projectSyncSchema,
} from "@scrapyard/protocol";
import { execa } from "execa";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Settings } from "../config.js";
import { committedFiles, nodeRuntime, verifyNodeProject } from "../environment.js";
import { RepositoryError, WorkflowConflictError } from "../errors.js";
import type { Services } from "../services.js";
import { ProjectStore } from "../store/projects.js";
import type { OpenAiCompatibilityGateway } from "./openai-gateway.js";
import { registerTaskCenter } from "./task-center.js";
import { registerWorkBoard } from "./work-board.js";

const route = "/v1/workspace/projects";
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
async function version(binary: string) {
  const result = await execa(binary, ["--version"], {
    reject: false,
    timeout: 4000,
    cwd: process.cwd(),
  });
  return result.exitCode === 0 ? (/\d+\.\d+\.\d+/.exec(result.stdout)?.[0] ?? null) : null;
}
async function accessible(dir: string, flags: number) {
  try {
    await fs.access(dir, flags);
    return (await fs.stat(dir)).isDirectory();
  } catch {
    return false;
  }
}
function checkKnown(known: string[], ids: string[]) {
  if (ids.some((id) => !known.includes(id)))
    throw new RepositoryError("找不到已登記的儲存庫，請重新掃描。");
}
function blocked(repoId: string, error: string): ProjectStatus {
  return {
    repoId,
    lastSync: null,
    head: null,
    branch: null,
    dirty: false,
    upstream: null,
    remoteHead: null,
    ahead: 0,
    behind: 0,
    setup: [],
    remoteSetup: [],
    manifest: false,
    remoteManifest: false,
    error,
  };
}
async function git(dir: string, ...args: string[]) {
  const result = await execa(
    "git",
    ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
    {
      cwd: dir,
      reject: false,
      timeout: 10000,
      maxBuffer: 1024 * 1024,
      env: { GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" },
    },
  );
  if (result.exitCode !== 0) throw new RepositoryError("無法讀取 Git 狀態。");
  return result.stdout;
}
// Only inspect committed regular files. No repository shell commands or script bodies enter the response.
async function recipe(dir: string, sha: string) {
  const entries = await git(
    dir,
    "ls-tree",
    sha,
    "--",
    "package.json",
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    "pyproject.toml",
    "uv.lock",
    "requirements.txt",
    "Cargo.toml",
    "go.mod",
    "scrapyard.manifest.yaml",
  );
  const files = new Set(
    entries
      .split("\n")
      .filter((line) => /^100(?:644|755) blob /.test(line))
      .map((line) => line.split("\t")[1]),
  );
  const setup: string[] = [];
  if (files.has("package.json")) {
    const manager = files.has("pnpm-lock.yaml")
      ? "pnpm"
      : files.has("yarn.lock")
        ? "yarn"
        : files.has("bun.lock") || files.has("bun.lockb")
          ? "bun"
          : "npm";
    const locked = files.has("package-lock.json") || files.has("npm-shrinkwrap.json");
    setup.push(
      manager === "npm"
        ? locked
          ? "npm ci"
          : "npm install"
        : manager === "yarn"
          ? "yarn install"
          : manager + " install --frozen-lockfile",
    );
    if (Number(await git(dir, "cat-file", "-s", sha + ":package.json")) <= 262144) {
      const text = await git(dir, "cat-file", "blob", sha + ":package.json");
      try {
        const pkg = JSON.parse(text);
        for (const key of ["build", "test"])
          if (typeof pkg?.scripts?.[key] === "string") setup.push(manager + " run " + key);
      } catch {
        setup.splice(0, setup.length, "請先修正 package.json 格式");
      }
    }
  }
  if (files.has("uv.lock") && files.has("pyproject.toml")) setup.push("uv sync --frozen");
  else if (files.has("requirements.txt"))
    setup.push("python3 -m venv .venv", ".venv/bin/python -m pip install -r requirements.txt");
  if (files.has("Cargo.toml")) setup.push("cargo build", "cargo test");
  if (files.has("go.mod")) setup.push("go mod download", "go test ./...");
  return { setup, manifest: files.has("scrapyard.manifest.yaml") };
}

async function tracking(dir: string, branch: string | null) {
  if (!branch) return null;
  const line = await git(
    dir,
    "for-each-ref",
    "--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)",
    "refs/heads/" + branch,
  );
  const [name, remote, source, dest] = line.split("\0");
  if (
    name !== "refs/heads/" + branch ||
    !remote ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/.test(remote) ||
    !source?.startsWith("refs/heads/") ||
    dest !== "refs/remotes/" + remote + "/" + source.slice(11)
  )
    return null;
  return { remote, source, dest, upstream: dest.slice(13) };
}
// Return a validated public path only. Never expose remote URLs, userinfo,
// filesystem paths, unknown hosts or Git configuration to a workspace.
async function origin(
  dir: string,
  tracked?: string,
): Promise<Pick<ProjectStatus, "provider" | "source">> {
  try {
    const names = (await git(dir, "remote")).split("\n").filter(Boolean);
    if (!names.length) return { provider: "local" };
    const remote =
      tracked ?? (names.includes("origin") ? "origin" : names.length === 1 ? names[0] : undefined);
    if (!remote || !/^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/.test(remote)) return { provider: "other" };
    const url = await git(dir, "remote", "get-url", "--all", remote);
    const match =
      /^(?:(?:https:\/\/|ssh:\/\/git@)(github|gitlab)\.com\/|git@(github|gitlab)\.com:)([^\s]+?)\/?$/i.exec(
        url,
      );
    if (match) {
      const source = match[3]!.replace(/\.git$/i, "");
      const host = (match[1] ?? match[2])!.toLowerCase();
      if (host === "github" && githubProjectSchema.safeParse(source).success)
        return { provider: "github", source };
      if (host === "gitlab" && gitlabProjectSchema.safeParse(source).success)
        return { provider: "gitlab", source };
    }
  } catch {
    // A missing or inaccessible remote must never be classified as local.
  }
  return { provider: "other" };
}
async function inspect(
  services: Services,
  store: ProjectStore,
  repoId: string,
): Promise<ProjectStatus> {
  try {
    const dir = await services.registry.resolve(repoId);
    if ((await git(dir, "rev-parse", "--is-bare-repository")) === "true")
      return blocked(repoId, "請使用含工作目錄的 clone");
    const status = await git(
      dir,
      "status",
      "--porcelain=v2",
      "--branch",
      "--untracked-files=normal",
      "--ignore-submodules=all",
    );
    const head = /^# branch\.oid (.+)$/m.exec(status)?.[1];
    if (!head || !oid.test(head)) return blocked(repoId, "尚無 commit，請先建立初始版本");
    const name = /^# branch\.head (.+)$/m.exec(status)?.[1];
    const branch = name && name !== "(detached)" ? name : null;
    const tracked = await tracking(dir, branch);
    const remoteHead = tracked
      ? ((await git(dir, "for-each-ref", "--format=%(refname) %(objectname)", tracked.dest))
          .split("\n")
          .find((line) => line.startsWith(tracked.dest + " "))
          ?.split(" ")[1] ?? null)
      : null;
    const [ahead, behind] = remoteHead
      ? (await git(dir, "rev-list", "--left-right", "--count", head + "..." + remoteHead))
          .split(/\s+/)
          .map(Number)
      : [0, 0];
    const local = await recipe(dir, head);
    const remote = remoteHead && remoteHead !== head ? await recipe(dir, remoteHead) : local;
    return {
      repoId,
      ...(await origin(dir, tracked?.remote)),
      head,
      branch,
      dirty: status.split("\n").some((line) => /^[12u?] /.test(line)),
      upstream: tracked?.upstream ?? null,
      lastSync: store.latest(repoId, branch, tracked?.upstream ?? null),
      checks: store.checks(repoId, head, remoteHead),
      remoteHead,
      ahead: ahead ?? 0,
      behind: behind ?? 0,
      ...local,
      remoteSetup: remote.setup,
      remoteManifest: remote.manifest,
      error: null,
    };
  } catch {
    return blocked(repoId, "無法讀取，請檢查 Git 與目錄權限");
  }
}

export function registerProjectRoutes(
  instance: FastifyInstance,
  services: Services,
  settings: Settings,
  gateway: OpenAiCompatibilityGateway,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const store = new ProjectStore(services.store.database);
  const busy = new Set<string>();
  app.get(route, async (_req, reply): Promise<ProjectCatalog> => {
    reply.header("cache-control", "private, no-store");
    const [gitVersion, npm, root, data, runtime] = await Promise.all([
      version("git"),
      version("npm"),
      accessible(settings.repositoryRoot, constants.R_OK | constants.X_OK),
      accessible(settings.dataDir, constants.W_OK | constants.X_OK),
      nodeRuntime(),
    ]);
    const projects: ProjectStatus[] = [];
    const ids = root ? await services.registry.list() : [];
    for (let i = 0; i < ids.length; i += 4)
      projects.push(
        ...(await Promise.all(ids.slice(i, i + 4).map((id) => inspect(services, store, id)))),
      );
    const groups = store.list();
    return {
      connectors: {
        github: settings.projectGithub === true,
        gitlab: settings.projectGitlab === true,
      },
      environment: {
        node: process.versions.node,
        runtime,
        git: gitVersion,
        npm,
        root,
        data,
        provider: settings.modelProvider,
        profile: settings.executionProfile,
        workers: settings.continuousEnabled ? settings.maxConcurrentSessions : 0,
      },
      groups,
      projects,
    };
  });
  app.post(route + "/source", { schema: { body: projectSourceSchema } }, async (req, reply) => {
    reply.header("cache-control", "private, no-store");
    const device = createHash("sha256")
      .update(req.headers.authorization ?? "loopback")
      .digest("hex");
    return services.projectSources.run(req.body, device);
  });
  app.post(route + "/groups", { schema: { body: groupRequestSchema } }, async (req) => {
    const body = req.body;
    if (!("remove" in body)) {
      checkKnown(await services.registry.list(), body.repoIds);
      for (const pin of body.pins ?? []) await validateBase({ ...pin, base: body.base });
    }
    return store.save(body);
  });
  app.post(route + "/sync", { schema: { body: projectSyncSchema } }, async (req) => {
    const { projects } = req.body;
    checkKnown(
      await services.registry.list(),
      projects.map((p) => p.repoId),
    );
    const results: ProjectSyncResult[] = [];
    async function fetchOne({
      repoId,
      branch,
      upstream,
    }: (typeof projects)[number]): Promise<ProjectSyncResult> {
      if (busy.has(repoId)) return { repoId, ok: false, message: "已有同步作業" };
      let receipt: ProjectSyncResult;
      busy.add(repoId);
      try {
        const dir = await services.registry.resolve(repoId);
        const active = await git(dir, "branch", "--show-current");
        const tracked = await tracking(dir, active);
        if (!tracked || branch !== active || upstream !== tracked.upstream) {
          return { repoId, ok: false, message: "追蹤分支已變更，請重新掃描" };
        }
        // Explicit refspec and empty refmap prevent configured mirror mappings from updating local branches.
        const result = await execa(
          "git",
          [
            "-c",
            "protocol.allow=never",
            "-c",
            "protocol.https.allow=always",
            "-c",
            "protocol.ssh.allow=always",
            "-c",
            "protocol.file.allow=always",
            "fetch",
            "--no-tags",
            "--no-prune",
            "--no-recurse-submodules",
            "--no-write-fetch-head",
            "--no-auto-maintenance",
            "--refmap=",
            "--",
            tracked.remote,
            tracked.source + ":" + tracked.dest,
          ],
          {
            cwd: dir,
            timeout: 30000,
            reject: false,
            env: { GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -o BatchMode=yes" },
          },
        );
        const ok = result.exitCode === 0;
        receipt = {
          repoId,
          ok,
          message: ok
            ? "已抓取上游"
            : result.timedOut
              ? "同步逾時"
              : "抓取失敗，請檢查遠端、權限與分支",
        };
      } catch {
        receipt = { repoId, ok: false, message: "無法存取儲存庫，請重新掃描" };
      } finally {
        busy.delete(repoId);
      }
      store.record(receipt, branch, upstream);
      return receipt;
    }
    for (let i = 0; i < projects.length; i += 3)
      results.push(...(await Promise.all(projects.slice(i, i + 3).map(fetchOne))));
    return results;
  });
  async function validateBase({ repoId, base, sha, template }: ProjectOpen) {
    checkKnown(await services.registry.list(), [repoId]);
    const state = await inspect(services, store, repoId);
    if (base === "upstream" && (busy.has(repoId) || state.lastSync?.ok === false))
      throw new WorkflowConflictError("上游同步尚未成功，請完成抓取後再開啟。");
    if ((base === "head" ? state.head : state.remoteHead) !== sha)
      throw new WorkflowConflictError("基準版本已變更，請重新掃描後再開啟。");
    if (template) {
      const group = store.list().find((g) => g.id === template.id);
      if (
        !group ||
        group.version !== template.version ||
        group.base !== base ||
        !group.pins?.some((pin) => pin.repoId === repoId && pin.sha === sha)
      )
        throw new WorkflowConflictError("版本組合已變更，請重新載入並核對版本。");
    }
  }
  const checking = new Set<string>();
  app.post(route + "/verify", { schema: { body: environmentRequestSchema } }, async (req) => {
    const { repoId, sha, downloads } = req.body;
    await validateBase(req.body);
    if (checking.has(repoId) || checking.size >= 2)
      throw new WorkflowConflictError("隔離建置進行中，請稍後再試。");
    checking.add(repoId);
    try {
      const result = await verifyNodeProject(
        async () => committedFiles(await services.registry.resolve(repoId), sha),
        { sha, cacheDir: settings.dataDir, downloads },
      );
      store.recordCheck(repoId, result);
      return result;
    } finally {
      checking.delete(repoId);
    }
  });
  const submit = registerTaskCenter(
    app,
    services,
    gateway,
    settings.maxConcurrentSessions,
    validateBase,
  );
  registerWorkBoard(app, services, settings.dataDir, checking, validateBase, submit);
  app.post(route + "/open", { schema: { body: projectOpenSchema } }, async (req) => {
    const { repoId, sha, sessionId } = req.body;
    await validateBase(req.body);
    const session = sessionId
      ? await services.engine.attachRepository(sessionId, repoId, sha)
      : await services.engine.createSession(repoId, undefined, sha);
    return { id: session.id, repoId, workflowMode: session.workflowMode };
  });
}
