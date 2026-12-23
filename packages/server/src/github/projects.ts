// SPDX-License-Identifier: Apache-2.0
import { randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  type GithubReview,
  githubProjectSchema,
  gitlabProjectSchema,
  hasProjectCredential,
  type ProjectAccount,
  type ProjectProvider,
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
import { gitlabApi, gitlabEnv } from "./gitlab.js";

const conflict = (message: string): never => {
  throw new WorkflowConflictError(message);
};
// Git prepends its helper directory in hooks. A relocated installation may
// otherwise resolve --exec-path to an unrelated system Git. Accept the
// launcher hint only when the same absolute directory is already on PATH.
const helper = process.env.GIT_EXEC_PATH;
const hostEnv = {
  ...(helper && path.isAbsolute(helper) && process.env.PATH?.split(path.delimiter).includes(helper)
    ? { GIT_EXEC_PATH: helper }
    : {}),
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
  GH_HOST: "github.com",
  GH_NO_UPDATE_NOTIFIER: "1",
  GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
  GH_NO_ANALYTICS: "1",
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
async function git(dir: string, args: string[], authenticated?: ProjectProvider) {
  const options = [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "http.followRedirects=false",
    "-c",
    "credential.helper=",
  ];
  if (authenticated === "github")
    options.push("-c", "credential.https://github.com.helper=!gh auth git-credential");
  if (authenticated === "gitlab")
    options.push("-c", "credential.https://gitlab.com.helper=!glab auth git-credential");
  // Resolve the Git installation before isolating network calls. Some hosts
  // have a PATH wrapper that needs HOME to find the configured Git version.
  const network = ["clone", "push", "ls-remote"].includes(args[0] ?? "");
  const execPath = network
    ? (
        await execa("git", ["--exec-path"], {
          env: hostEnv,
          extendEnv: false,
          timeout: 5000,
        })
      ).stdout
    : undefined;
  if (execPath !== undefined && !path.isAbsolute(execPath))
    throw new Error("Invalid Git installation");
  const config = hostEnv.XDG_CONFIG_HOME ?? (hostEnv.HOME && path.join(hostEnv.HOME, ".config"));
  const { stdout } = await execa(
    execPath ? path.join(execPath, "git") : "git",
    [...options, ...args],
    {
      cwd: dir,
      env: {
        ...hostEnv,
        // libcurl also probes ~/.netrc, independently of Git credential helpers.
        ...(execPath ? { HOME: "/", GIT_EXEC_PATH: execPath } : {}),
        ...(authenticated && config ? { XDG_CONFIG_HOME: config } : {}),
        ...(authenticated === "gitlab" ? gitlabEnv : {}),
      },
      extendEnv: false,
      timeout: 90000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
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
      cwd: "/",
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
const labels = { github: "GitHub", gitlab: "GitLab" };
const remote = (provider: ProjectProvider, repo: string) =>
  provider === "gitlab"
    ? "https://gitlab.com/" + gitlabProjectSchema.parse(repo)
    : "https://github.com/" + githubProjectSchema.parse(repo);
class ProjectGitHost {
  constructor(private provider: ProjectProvider) {}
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
        remote(this.provider, source) + ".git",
        ".",
      ],
      authenticated ? this.provider : undefined,
    );
    // Do not check out symlinks or gitlinks into an agent workspace.
    const tree = await git(dir, ["ls-tree", "-rz", "HEAD"]);
    if (!tree || tree.split("\0").some((row) => row && !/^100(?:644|755) blob /.test(row)))
      return conflict("只接受有初始版本且不含符號連結或子模組的儲存庫。");
    await git(dir, ["checkout", "--quiet", "HEAD", "--", "."]);
  }
  async push(dir: string, destination: string, branch: string) {
    const ref = "refs/heads/" + branch;
    await git(dir, ["check-ref-format", ref]);
    const url = remote(this.provider, destination) + ".git";
    const sha = await git(dir, ["rev-parse", "HEAD"]);
    await git(dir, ["push", "--porcelain", "--", url, "HEAD:" + ref], this.provider);
    const tip = await git(dir, ["ls-remote", "--refs", "--", url, ref], this.provider);
    if (tip !== sha + "\t" + ref) throw Error("Unexpected upstream revision");
    return sha;
  }
}

export class GithubHost extends ProjectGitHost {
  constructor() {
    super("github");
  }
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
}

class GitlabHost extends ProjectGitHost {
  constructor() {
    super("gitlab");
  }
  owner = gitlabApi.owner;
  list = gitlabApi.list;
  create = gitlabApi.create;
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
  const text = data.toString("latin1");
  if (
    hasProjectCredential(text) ||
    /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:AKIA[A-Z0-9]{16}|sk-[a-zA-Z0-9_-]{32,})\b/.test(
      text,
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
  provider: ProjectProvider;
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
  readonly gitlab = new GitlabHost();
  constructor(
    private registry: RepositoryRegistry,
    private store: EventStore,
    private enabled: boolean,
    private gitlabEnabled = false,
  ) {}
  private prune() {
    for (const map of [this.uploads, this.grants])
      for (const [id, row] of map) if (row.expires <= Date.now()) map.delete(id);
  }
  private challenge(device: string, owner: string, review: GithubReview, preview?: Preview) {
    const provider = review.provider ?? "github";
    if (this.grants.size >= 64) return conflict("請稍後再要求 " + labels[provider] + " 核准。");
    const proof = randomUUID(),
      code = randomBytes(6).toString("hex").toUpperCase(),
      expires = Date.now() + 300000;
    this.grants.set(proof, {
      provider,
      device,
      owner,
      code,
      expires,
      state: "pending",
      review,
      ...(preview ? { preview: { ...preview } } : {}),
    });
    return { code, proof, expires, ...(provider === "gitlab" ? { provider } : {}) };
  }
  review(code: string, decision?: boolean, provider: ProjectProvider = "github") {
    this.prune();
    const grant = [...this.grants.values()].find(
      (g) => g.provider === provider && g.code === code && g.state === "pending",
    );
    if (!grant) return conflict("找不到待核准的 " + labels[provider] + " 請求，請重新發起。");
    if (decision !== undefined) {
      grant.state = decision ? "approved" : "denied";
      if (decision && grant.review.action === "connect") grant.expires = Date.now() + 900000;
    }
    return { ...grant.review };
  }
  private async authorized(
    device: string,
    proof: string,
    action: GithubReview["action"],
    provider: ProjectProvider,
  ) {
    const grant = this.grants.get(proof);
    if (
      !grant ||
      grant.provider !== provider ||
      grant.device !== device ||
      grant.review.action !== action ||
      grant.expires <= Date.now()
    )
      return conflict(labels[provider] + " 授權已失效，請重新連線。");
    if (grant.state !== "approved")
      return conflict(
        grant.state === "denied" ? "編輯器已拒絕，請重新發起。" : "請先在 VS Code 核准此代碼。",
      );
    if ((await this[provider].owner()) !== grant.owner)
      return conflict(labels[provider] + " 帳號已變動，請重新核准。");
    // A cancellation, expiry or concurrent publish can win during the CLI call.
    if (this.grants.get(proof) !== grant || grant.expires <= Date.now())
      return conflict(labels[provider] + " 授權已失效，請重新連線。");
    if (action === "publish") this.grants.delete(proof);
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
  async scaffold(name: string, readme?: string) {
    return this.create(projectNameSchema.parse(name), (dir) =>
      initialize(dir, new Map([["README.md", Buffer.from(readme ?? "# " + name + "\n")]])),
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
    const provider = req.provider ?? "github";
    const host = this[provider],
      label = labels[provider];
    const grant = await this.authorized(device, req.proof, "publish", provider);
    const { review, preview } = grant;
    if (
      !preview ||
      (preview.provider ?? "github") !== provider ||
      (review.provider ?? "github") !== provider ||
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
      const verify = async () => {
        const connection = await this.authorized(device, preview.proof, "connect", provider);
        if (connection.owner !== grant.owner || grant.expires <= Date.now())
          return conflict(label + " 授權已失效。");
      };
      await verify();
      const restricted = preview.visibility === "private";
      const created = await host
        .create(preview.name, restricted)
        .catch(() =>
          conflict("無法確認 " + label + " 建庫結果。請檢查同名儲存庫與權限，未推送檔案。"),
        );
      if (created.destination !== review.destination || created.private !== restricted)
        return conflict(label + " 回報的帳號或可見度不符，未推送檔案。請檢查新儲存庫。");
      await verify().catch(() => conflict(label + " 已建立儲存庫，但授權已變動，未推送檔案。"));
      const sha = await host
        .push(dir, review.destination, created.branch)
        .catch(() =>
          conflict(
            "儲存庫已建立，但未確認推送結果。請先在 " +
              label +
              " 檢查 " +
              review.destination +
              "，勿重複建立。",
          ),
        );
      return {
        url: remote(provider, review.destination),
        sha,
        visibility: review.visibility,
        ...(provider === "gitlab" ? { provider } : {}),
      };
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
  async run(req: ProjectSourceRequest, device: string) {
    this.prune();
    const provider = ("provider" in req && req.provider) || "github";
    const providerInfo = provider === "gitlab" ? ({ provider } as const) : {};
    const host = this[provider];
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
          const upload = this.uploads.get(req.proof);
          const grant = this.grants.get(req.proof);
          if (
            (upload && (req.provider || upload.device !== device)) ||
            (grant && (grant.provider !== provider || grant.device !== device))
          )
            return conflict("裝置或平台與授權不符。");
          if (upload) this.uploads.delete(req.proof);
          if (grant) {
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
      }
      if (req.action === "clone" && !req.proof)
        return await this.create(req.name, (dir) => host.clone(dir, req.source, false));
      if (!(provider === "gitlab" ? this.gitlabEnabled : this.enabled))
        return conflict(
          "管理員尚未啟用 SCRAPYARD_PROJECT_" + provider.toUpperCase() + "。仍可複製公開專案。",
        );
      if (req.action === "clone") {
        const proof = req.proof!;
        await this.authorized(device, proof, "connect", provider);
        return await this.create(req.name, async (dir) => {
          await host.clone(dir, req.source, true);
          await this.authorized(device, proof, "connect", provider);
        });
      }
      if (req.action === "connect") {
        const owner = await host.owner();
        return this.challenge(device, owner, { action: "connect", owner, ...providerInfo });
      }
      if (req.action === "publish") return await this.publish(req, device);
      const { owner } = await this.authorized(device, req.proof, "connect", provider);
      if (req.action === "repos") {
        const result: ProjectAccount = { owner, ...providerInfo, ...(await host.list(req.page)) };
        await this.authorized(device, req.proof, "connect", provider);
        return result;
      }
      const { files, bytes, excluded } = await this.snapshot(req);
      await this.authorized(device, req.proof, "connect", provider);
      const destination = owner + "/" + req.name;
      const challenge = this.challenge(
        device,
        owner,
        {
          action: "publish",
          ...providerInfo,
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
          : "無法處理專案。請檢查目錄權限、檔案大小、" + labels[provider] + " 連線及版本。",
      );
    }
  }
}
