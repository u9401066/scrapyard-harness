// SPDX-License-Identifier: Apache-2.0
import { randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  type GithubReview,
  githubProjectSchema,
  type ProjectAccount,
  type ProjectSourceRequest,
  portableProjectPath,
  projectLimits,
  projectNameSchema,
} from "@scrapyard/protocol";
import { execa } from "execa";
import { z } from "zod";
import type { RepositoryRegistry } from "../backends/repository-registry.js";
import { committedFiles, type Snapshot } from "../environment.js";
import { RepositoryError, WorkflowConflictError } from "../errors.js";
import type { EventStore } from "../store/event-store.js";

const conflict = (message: string): never => {
  throw new WorkflowConflictError(message);
};
const hostEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  GH_HOST: "github.com",
  GH_PROMPT_DISABLED: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_NO_LAZY_FETCH: "1",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ALLOW_PROTOCOL: "https",
  GIT_AUTHOR_NAME: "Scrapyard",
  GIT_AUTHOR_EMAIL: "scrapyard@localhost",
  GIT_COMMITTER_NAME: "Scrapyard",
  GIT_COMMITTER_EMAIL: "scrapyard@localhost",
};
async function git(dir: string, args: string[], authenticated = false) {
  const options = [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "http.followRedirects=false",
    "-c",
    "credential.helper=",
  ];
  if (authenticated)
    options.push("-c", "credential.https://github.com.helper=!gh auth git-credential");
  const { stdout } = await execa("git", [...options, ...args], {
    cwd: dir,
    env: hostEnv,
    extendEnv: false,
    timeout: 90000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}
async function api(endpoint: string, jq: string, body?: object) {
  const { stdout } = await execa(
    "gh",
    [
      "api",
      "--hostname",
      "github.com",
      endpoint,
      "--jq",
      jq,
      ...(body ? ["--method", "POST", "--input", "-"] : []),
    ],
    {
      env: hostEnv,
      extendEnv: false,
      timeout: 25000,
      maxBuffer: 1024 * 1024,
      ...(body ? { input: JSON.stringify(body) } : {}),
    },
  );
  return stdout;
}
const login = z.string().regex(/^[a-zA-Z0-9-]{1,39}$/);
const remote = (repo: string) => "https://github.com/" + repo;
export class GithubHost {
  async owner() {
    try {
      return login.parse(await api("user", ".login"));
    } catch {
      return conflict(
        "無法連線 GitHub。請管理員在 Harness 主機完成 gh auth login 並確認帳號權限。",
      );
    }
  }
  async list(page: number) {
    const raw = await api(
      "user/repos?sort=updated&per_page=30&page=" + page,
      "[.[] | {source:.full_name, private:.private}]",
    );
    const rows = z
      .array(z.object({ source: z.string(), private: z.boolean() }))
      .parse(JSON.parse(raw));
    return {
      repos: rows.filter((r) => githubProjectSchema.safeParse(r.source).success),
      more: rows.length === 30,
    };
  }
  async clone(dir: string, source: string, authenticated: boolean) {
    await git(
      dir,
      [
        "clone",
        "--template=",
        "--no-checkout",
        "--single-branch",
        "--no-tags",
        "--",
        remote(source) + ".git",
        ".",
      ],
      authenticated,
    );
    // Do not check out symlinks or gitlinks into an agent workspace.
    const tree = await git(dir, ["ls-tree", "-rz", "HEAD"]);
    if (!tree || tree.split("\0").some((row) => row && !/^100(?:644|755) blob /.test(row)))
      return conflict("只接受有初始版本且不含符號連結或子模組的儲存庫。");
    await git(dir, ["checkout", "--quiet", "HEAD", "--", "."]);
  }
  async create(name: string, privateRepo: boolean) {
    const raw = await api(
      "user/repos",
      "{destination:.full_name, private:.private, branch:.default_branch}",
      { name, private: privateRepo, auto_init: false },
    );
    return z
      .object({ destination: githubProjectSchema, private: z.boolean(), branch: z.string().min(1) })
      .parse(JSON.parse(raw));
  }
  async push(dir: string, destination: string, branch: string) {
    const ref = "refs/heads/" + branch;
    await git(dir, ["check-ref-format", ref]);
    const url = remote(destination) + ".git";
    const sha = await git(dir, ["rev-parse", "HEAD"]);
    await git(dir, ["push", "--porcelain", "--", url, "HEAD:" + ref], true);
    const tip = await git(dir, ["ls-remote", "--refs", "--", url, ref], true);
    if (tip !== sha + "\t" + ref) throw Error("Unexpected upstream revision");
    return sha;
  }
}

const demo = () =>
  new Map([
    [
      "README.md",
      Buffer.from(
        "# Temperature Lab\n\nRun node --test. Try adding a Fahrenheit to Celsius converter.\n",
      ),
    ],
    [
      "package.json",
      Buffer.from(
        JSON.stringify(
          {
            name: "temperature-lab",
            version: "1.0.0",
            private: true,
            scripts: { build: "node --check temperature.mjs", test: "node --test" },
          },
          null,
          2,
        ) + "\n",
      ),
    ],
    [
      "package-lock.json",
      Buffer.from(
        JSON.stringify(
          {
            name: "temperature-lab",
            version: "1.0.0",
            lockfileVersion: 3,
            requires: true,
            packages: { "": { name: "temperature-lab", version: "1.0.0" } },
          },
          null,
          2,
        ) + "\n",
      ),
    ],
    [
      "temperature.mjs",
      Buffer.from("export const fahrenheit = (celsius) => celsius * 9 / 5 + 32;\n"),
    ],
    [
      "temperature.test.mjs",
      Buffer.from(
        'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { fahrenheit } from "./temperature.mjs";\ntest("water freezing point", () => assert.equal(fahrenheit(0), 32));\ntest("water boiling point", () => assert.equal(fahrenheit(100), 212));\n',
      ),
    ],
  ]);
function checkContent(data: Buffer) {
  if (
    /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{40,}|AKIA[A-Z0-9]{16}|sk-[a-zA-Z0-9_-]{32,})\b/.test(
      data.toString("latin1"),
    )
  )
    throw new RepositoryError("偵測到疑似金鑰，已停止。請移除敏感資料後重試。");
}
async function initialize(dir: string, files: Snapshot, executable = new Set<string>()) {
  if (!files.size) throw new RepositoryError("沒有可用檔案。");
  for (const [name, data] of files) {
    if (!portableProjectPath(name)) throw new RepositoryError("不允許的檔案路徑。");
    checkContent(data);
    const dest = path.join(dir, name);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, data, { flag: "wx", mode: executable.has(name) ? 0o755 : 0o644 });
  }
  await git(dir, ["init", "--template=", "--quiet", "--initial-branch=main"]);
  await git(dir, ["add", "--force", "--all", "--", "."]);
  await git(dir, ["commit", "--quiet", "-m", "Initial project snapshot"]);
}
type Upload = {
  device: string;
  name: string;
  expires: number;
  count: number;
  bytes: number;
  total: number;
  files: Snapshot;
  keys: Set<string>;
};
type Preview = Extract<ProjectSourceRequest, { action: "preview" }>;
type Grant = {
  device: string;
  owner: string;
  code: string;
  expires: number;
  state: "pending" | "approved" | "denied";
  review: GithubReview;
  preview?: Preview;
};
export class ProjectSources {
  private readonly uploads = new Map<string, Upload>();
  private readonly grants = new Map<string, Grant>();
  private readonly busy = new Set<string>();
  readonly github = new GithubHost();
  constructor(
    private registry: RepositoryRegistry,
    private store: EventStore,
    private enabled: boolean,
  ) {}
  private prune() {
    for (const map of [this.uploads, this.grants])
      for (const [id, row] of map) if (row.expires <= Date.now()) map.delete(id);
  }
  private challenge(device: string, owner: string, review: GithubReview, preview?: Preview) {
    if (this.grants.size >= 64) return conflict("請稍後再要求 GitHub 核准。");
    const proof = randomUUID(),
      code = randomBytes(6).toString("hex").toUpperCase(),
      expires = Date.now() + 300000;
    this.grants.set(proof, {
      device,
      owner,
      code,
      expires,
      state: "pending",
      review,
      ...(preview ? { preview } : {}),
    });
    return { code, proof, expires };
  }
  review(code: string, decision?: boolean) {
    this.prune();
    const grant = [...this.grants.values()].find((g) => g.code === code && g.state === "pending");
    if (!grant) return conflict("找不到待核准的 GitHub 請求，請重新發起。");
    if (decision !== undefined) {
      grant.state = decision ? "approved" : "denied";
      if (decision && grant.review.action === "connect") grant.expires = Date.now() + 900000;
    }
    return grant.review;
  }
  private async authorized(device: string, proof: string, action: GithubReview["action"]) {
    const grant = this.grants.get(proof);
    if (
      !grant ||
      grant.device !== device ||
      grant.review.action !== action ||
      grant.expires <= Date.now()
    )
      return conflict("GitHub 授權已失效，請重新連線。");
    if (grant.state !== "approved")
      return conflict(
        grant.state === "denied" ? "編輯器已拒絕，請重新發起。" : "請先在 VS Code 核准此代碼。",
      );
    if (action === "publish") this.grants.delete(proof);
    if ((await this.github.owner()) !== grant.owner)
      return conflict("GitHub 帳號已變動，請重新核准。");
    return grant;
  }
  private async available(root: string, name: string) {
    try {
      await fs.lstat(path.join(root, name));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
    return conflict("已有同名專案或資料夾，請換一個名稱。");
  }
  async scaffold(name: string) {
    return this.create(projectNameSchema.parse(name), (dir) =>
      initialize(dir, new Map([["README.md", Buffer.from("# " + name + "\n")]])),
    );
  }
  private async create(name: string, write: (dir: string) => Promise<void>) {
    const root = await fs.realpath(this.registry.root);
    if (this.busy.has(name) || this.busy.size >= 3) return conflict("專案正在建立，請稍後再試。");
    this.busy.add(name);
    try {
      await this.available(root, name);
      const tmp = await fs.mkdtemp(path.join(root, ".scrapyard-import-"));
      try {
        await write(tmp);
        const sha = await git(tmp, ["rev-parse", "--verify", "HEAD"]);
        await this.available(root, name);
        await fs.rename(tmp, path.join(root, name));
        return { repoId: name, sha };
      } catch (e) {
        await fs.rm(tmp, { force: true, recursive: true });
        throw e;
      }
    } finally {
      this.busy.delete(name);
    }
  }
  private async snapshot(request: Preview) {
    const { repoId, sha, sessionId } = request;
    if (!(await this.registry.list()).includes(repoId)) return conflict("請選取已登記的專案。");
    const repo = await this.registry.resolve(repoId);
    if (sessionId) {
      const session = this.store.getConversation(sessionId);
      if (
        session.workflowMode !== "ACT" ||
        session.repoId !== repoId ||
        session.repoPath !== repo ||
        !this.store.listCheckpoints(sessionId).some((c) => c.sha === sha)
      )
        return conflict("只能匯出這個專案 ACT 對話中已建立的 checkpoint。");
    } else if ((await git(repo, ["rev-parse", "HEAD"])) !== sha)
      return conflict("專案版本已變動，請重新預覽。");
    const executable = new Set<string>();
    let seen = 0;
    const files = await committedFiles(repo, sha, (name, exec) => {
      seen++;
      if (exec) executable.add(name);
      return portableProjectPath(name);
    });
    let bytes = 0;
    for (const data of files.values()) {
      checkContent(data);
      bytes += data.length;
    }
    return { files, executable, bytes, excluded: seen - files.size };
  }
  private async publish(req: Extract<ProjectSourceRequest, { action: "publish" }>, device: string) {
    const grant = await this.authorized(device, req.proof, "publish");
    const { review, preview } = grant;
    if (
      !preview ||
      review.action !== "publish" ||
      req.confirm !== review.destination ||
      req.visibility !== review.visibility
    )
      return conflict("請重新確認目的地與公開範圍。");
    const { files, executable } = await this.snapshot(preview);
    const dir = await fs.mkdtemp(
      path.join(await fs.realpath(this.registry.root), ".scrapyard-export-"),
    );
    try {
      await initialize(dir, files, executable);
      if ((await this.github.owner()) !== grant.owner) return conflict("GitHub 帳號已變動。");
      const restricted = preview.visibility === "private";
      const created = await this.github
        .create(preview.name, restricted)
        .catch(() => conflict("無法確認 GitHub 建庫結果。請檢查同名儲存庫與權限，未推送檔案。"));
      if (created.destination !== review.destination || created.private !== restricted)
        return conflict("GitHub 回報的帳號或可見度不符，未推送檔案。請檢查新儲存庫。");
      const sha = await this.github
        .push(dir, review.destination, created.branch)
        .catch(() =>
          conflict(
            "儲存庫已建立，但未確認推送結果。請先在 GitHub 檢查 " +
              review.destination +
              "，勿重複建立。",
          ),
        );
      return { url: remote(review.destination), sha, visibility: review.visibility };
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
  async run(req: ProjectSourceRequest, device: string) {
    this.prune();
    try {
      switch (req.action) {
        case "demo":
          return await this.create(req.name, (dir) => initialize(dir, demo()));
        case "begin": {
          if (this.uploads.size >= 4) return conflict("同時匯入過多資料夾，請稍後再試。");
          const proof = randomUUID();
          this.uploads.set(proof, {
            device,
            name: req.name,
            count: req.count,
            bytes: req.bytes,
            total: 0,
            files: new Map(),
            keys: new Set(),
            expires: Date.now() + 600000,
          });
          return { proof };
        }
        case "cancel": {
          if (this.uploads.get(req.proof)?.device === device) this.uploads.delete(req.proof);
          if (this.grants.get(req.proof)?.device === device) {
            this.grants.delete(req.proof);
            for (const [id, g] of this.grants)
              if (g.preview?.proof === req.proof) this.grants.delete(id);
          }
          return { cancelled: true };
        }
        case "batch":
        case "finish": {
          const u = this.uploads.get(req.proof);
          if (!u || u.device !== device)
            return conflict("匯入期限已過或裝置不符，請重新選擇資料夾。");
          this.uploads.delete(req.proof);
          if (req.action === "finish") {
            if (u.files.size !== u.count || u.total !== u.bytes)
              return conflict("上傳不完整，未建立專案。");
            return await this.create(u.name, (dir) => initialize(dir, u.files));
          }
          let size = 0;
          for (const f of req.files) {
            const key = f.path.normalize("NFC").toLowerCase(),
              data = Buffer.from(f.data, "base64");
            size += data.length;
            u.total += data.length;
            if (
              u.keys.has(key) ||
              u.files.size >= u.count ||
              u.total > u.bytes ||
              size > projectLimits.batch
            )
              return conflict("檔案重複、過大或清單已變更。");
            checkContent(data);
            u.files.set(f.path, data);
            u.keys.add(key);
          }
          this.uploads.set(req.proof, u);
          return { received: u.files.size };
        }
        case "clone": {
          if (req.proof) await this.authorized(device, req.proof, "connect");
          return await this.create(req.name, (dir) =>
            this.github.clone(dir, req.source, !!req.proof),
          );
        }
      }
      if (!this.enabled)
        return conflict("管理員尚未啟用 SCRAPYARD_PROJECT_GITHUB。仍可複製公開專案。");
      if (req.action === "connect") {
        const owner = await this.github.owner();
        return this.challenge(device, owner, { action: "connect", owner });
      }
      if (req.action === "publish") return await this.publish(req, device);
      const { owner } = await this.authorized(device, req.proof, "connect");
      if (req.action === "repos") {
        const result: ProjectAccount = { owner, ...(await this.github.list(req.page)) };
        return result;
      }
      const { files, bytes, excluded } = await this.snapshot(req);
      const destination = owner + "/" + req.name;
      const challenge = this.challenge(
        device,
        owner,
        {
          action: "publish",
          destination,
          visibility: req.visibility,
          repoId: req.repoId,
          sha: req.sha,
          count: files.size,
        },
        req,
      );
      return {
        ...challenge,
        destination,
        visibility: req.visibility,
        sha: req.sha,
        paths: [...files.keys()],
        bytes,
        excluded,
      };
    } catch (e) {
      if (e instanceof WorkflowConflictError || e instanceof RepositoryError) throw e;
      throw new RepositoryError(
        req.action === "clone"
          ? "複製失敗。請確認儲存庫、存取權限及主機連線。"
          : "無法處理專案。請檢查目錄權限、檔案大小、GitHub 連線及版本。",
      );
    }
  }
}
