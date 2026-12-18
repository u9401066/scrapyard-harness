// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type GitHubWorkLink,
  type GitHubWorkRequest,
  type GitHubWorkResponse,
  githubWorkLink,
  githubWorkRequest,
  githubWorkResponse,
} from "@scrapyard/protocol";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { WorkflowConflictError } from "../errors.js";
import { WebAccess } from "../http/web-access.js";

type Pending = {
  secret: string;
  code: string;
  expires: number;
  interval: number;
  next: number;
  polling: boolean;
};
type Connected = {
  token: string;
  expires: number;
  preview?: { proof: string; id: string; link: GitHubWorkLink };
};
const fail = (message = "無法取得 GitHub 資料，請檢查安裝範圍與授權。"): never => {
  throw new WorkflowConflictError(message);
};
async function request(path: string, init: RequestInit) {
  try {
    const r = await fetch(path, { ...init, redirect: "error", signal: AbortSignal.timeout(10000) });
    if (!r.ok) return fail();
    return (await r.json()) as Record<string, unknown>;
  } catch {
    return fail();
  }
}
export class GitHubApp {
  private sessions = new Map<string, Pending | Connected>();
  private starting = new Map<string, symbol>();
  constructor(
    private db: DatabaseSync,
    private client = process.env.SCRAPYARD_GITHUB_APP_CLIENT_ID,
  ) {}
  private async auth(path: string, fields: Record<string, string> = {}) {
    return request("https://github.com/login/" + path, {
      method: "POST",
      headers: { Accept: "application/json" },
      body: new URLSearchParams({ client_id: this.client!, ...fields }),
    });
  }
  clear() {
    this.sessions.clear();
  }
  expire() {
    for (const [key, s] of this.sessions) if (s.expires <= Date.now()) this.sessions.delete(key);
  }
  async run(input: GitHubWorkRequest, key: string): Promise<GitHubWorkResponse> {
    this.expire();
    const current = this.sessions.get(key);
    if (input.action === "disconnect") {
      this.sessions.delete(key);
      this.starting.delete(key);
      return { status: "idle" };
    }
    if (input.action === "unlink") {
      this.db.prepare("DELETE FROM work_github WHERE item_id=? AND url=?").run(input.id, input.url);
      return this.run({ action: "status" }, key);
    }
    if (!this.client) return { status: "disabled" };
    if (input.action === "begin") {
      if (current || this.starting.has(key) || this.sessions.size + this.starting.size >= 128)
        return fail("請先查看目前的連線狀態。");
      const requestId = Symbol();
      this.starting.set(key, requestId);
      try {
        const data = await this.auth("device/code");
        if (
          this.starting.get(key) !== requestId ||
          data.verification_uri !== "https://github.com/login/device" ||
          typeof data.device_code !== "string" ||
          !data.device_code ||
          typeof data.user_code !== "string" ||
          !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(data.user_code) ||
          !Number.isSafeInteger(data.expires_in) ||
          !Number.isSafeInteger(data.interval)
        )
          return fail("請檢查 GitHub App 的 Client ID 與 Device Flow 設定。");
        const interval = Math.max(5, Number(data.interval)) * 1000;
        this.sessions.set(key, {
          secret: data.device_code,
          code: data.user_code,
          expires: Date.now() + Math.min(900, Number(data.expires_in)) * 1000,
          interval,
          next: Date.now() + interval,
          polling: false,
        });
      } finally {
        if (this.starting.get(key) === requestId) this.starting.delete(key);
      }
      return this.run({ action: "status" }, key);
    }
    if (!current) {
      if (input.action === "status") return { status: "idle" };
      return fail("請在本裝置重新連結 GitHub。");
    }
    if ("secret" in current) {
      if (input.action === "poll" && current.next <= Date.now() && !current.polling) {
        current.polling = true;
        try {
          const data = await this.auth("oauth/access_token", {
            device_code: current.secret,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          });
          if (this.sessions.get(key) !== current || current.expires <= Date.now())
            return fail("連線已取消或到期。");
          if (
            typeof data.access_token === "string" &&
            data.access_token &&
            String(data.token_type).toLowerCase() === "bearer"
          ) {
            const seconds = Number.isSafeInteger(data.expires_in)
              ? Math.min(3600, Number(data.expires_in))
              : 3600;
            this.sessions.set(key, {
              token: data.access_token,
              expires: Date.now() + seconds * 1000,
            });
            return this.run({ action: "status" }, key);
          }
          if (data.error === "slow_down")
            current.interval = Math.max(
              current.interval + 5000,
              Number.isSafeInteger(data.interval) ? Number(data.interval) * 1000 : 0,
            );
          else if (data.error !== "authorization_pending") {
            this.sessions.delete(key);
            return fail("GitHub 授權未完成，請重新連結。");
          }
        } finally {
          current.next = Date.now() + current.interval;
          current.polling = false;
        }
      } else if (input.action !== "poll" && input.action !== "status")
        return fail("仍在等待授權。");
      return {
        status: "pending",
        code: current.code,
        expires: current.expires,
        wait: Math.max(1, Math.ceil((current.next - Date.now()) / 1000)),
      };
    }
    const connected = { status: "connected" as const, expires: current.expires };
    if (input.action === "status" || input.action === "poll") return connected;
    const { id, url } = input;
    if (!this.db.prepare("SELECT 1 FROM work_items WHERE id=?").get(id))
      return fail("工作項目不存在。");
    if (input.action === "share") {
      const saved = current.preview;
      if (
        !saved ||
        saved.id !== id ||
        saved.link.url !== url ||
        saved.proof !== input.proof ||
        saved.link.checkedAt + 120000 <= Date.now()
      )
        return fail("預覽已過期，請重新查詢。");
      this.db
        .prepare(
          "INSERT INTO work_github VALUES(?,?,?,?) ON CONFLICT(item_id,url) DO UPDATE SET state=excluded.state,checked_at=excluded.checked_at",
        )
        .run(id, url, saved.link.state, saved.link.checkedAt);
      delete current.preview;
      return connected;
    }
    const get = (part: string) =>
      request("https://api.github.com/" + part, {
        headers: {
          Authorization: "Bearer " + current.token,
          Accept: "application/vnd.github+json",
        },
      });
    const [, , , owner, repo, kind, n] = url.split("/");
    const full = owner + "/" + repo;
    // Public API results may include resources outside the installation. Check membership first.
    const installations = (await get("user/installations?per_page=100")).installations;
    if (!Array.isArray(installations)) return fail();
    const install = installations.find(
      (i) => i?.account?.login?.toLowerCase() === owner?.toLowerCase(),
    );
    if (!Number.isSafeInteger(install?.id))
      return fail("請先為該帳號安裝 GitHub App，並選取儲存庫。");
    let allowed = false;
    for (let page = 1; page <= 10; page++) {
      const repos = (
        await get("user/installations/" + install.id + "/repositories?per_page=100&page=" + page)
      ).repositories;
      if (!Array.isArray(repos)) return fail();
      allowed = repos.some((r) => r?.full_name?.toLowerCase() === full.toLowerCase());
      if (allowed || repos.length < 100) break;
    }
    if (!allowed) return fail("這個儲存庫不在目前可讀的安裝範圍。");
    const record = await get(
      "repos/" + full + "/" + (kind === "pull" ? "pulls" : "issues") + "/" + n,
    );
    if (
      this.sessions.get(key) !== current ||
      current.expires <= Date.now() ||
      typeof record.html_url !== "string" ||
      record.html_url.toLowerCase() !== url.toLowerCase() ||
      typeof record.title !== "string" ||
      !["open", "closed"].includes(String(record.state))
    )
      return fail();
    const link = githubWorkLink.parse({
      url,
      state: kind === "pull" && record.merged === true ? "merged" : record.state,
      checkedAt: Date.now(),
    });
    const proof = randomUUID();
    current.preview = { id, link, proof };
    return { ...connected, preview: { ...link, proof, title: record.title.slice(0, 160) } };
  }
}
export function registerGitHubApp(app: FastifyInstance, db: DatabaseSync) {
  const connector = new GitHubApp(db);
  const timer = setInterval(() => connector.expire(), 60000);
  timer.unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
    connector.clear();
  });
  const access = new WebAccess(db);
  app
    .withTypeProvider<ZodTypeProvider>()
    .post(
      "/v1/workspace/projects/github",
      { schema: { body: githubWorkRequest } },
      async (req, reply) => {
        reply.header("cache-control", "private, no-store");
        const device = req.headers.authorization?.match(/^Bearer (sydw_[A-Za-z0-9_-]{43})$/)?.[1];
        if (!device || !access.deviceExpiry(device))
          return reply.code(401).send({ error: "需要已配對的瀏覽器。" });
        const key = createHash("sha256").update(device).digest("hex");
        return githubWorkResponse.parse(await connector.run(req.body, key));
      },
    );
}
