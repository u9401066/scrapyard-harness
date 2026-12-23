// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { gitlabProjectSchema, gitlabSlugSchema } from "@scrapyard/protocol";
import { execa } from "execa";
import { z } from "zod";
import { WorkflowConflictError } from "../errors.js";

// Git and the API use the same host account. Never run auth token, accept a
// credential from the browser, or inherit the caller's API, proxy or debug flags.
const config =
  process.env.XDG_CONFIG_HOME ?? (process.env.HOME && path.join(process.env.HOME, ".config"));
export const gitlabEnv = {
  GLAB_CONFIG_DIR: config && path.join(config, "glab-cli"),
  GITLAB_HOST: "gitlab.com",
  GITLAB_API_HOST: "gitlab.com",
  GLAB_API_PROTOCOL: "https",
  GLAB_CHECK_UPDATE: "false",
  GLAB_SEND_TELEMETRY: "false",
  GLAB_USE_KEYRING: "true",
  GLAB_SKIP_TLS_VERIFY: "false",
  GLAB_DEBUG: "false",
  GLAB_NO_PROMPT: "1",
  GLAB_COLOR: "never",
};
const visibility = z.enum(["public", "private", "internal"]);
async function api(endpoint: string, jq: string, body?: object): Promise<unknown> {
  const { stdout } = await execa(
    "glab",
    [
      "api",
      "--hostname",
      "gitlab.com",
      endpoint,
      "--jq",
      jq,
      ...(body ? ["--method", "POST", "--input", "-"] : []),
    ],
    {
      cwd: "/",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
        ...gitlabEnv,
      },
      extendEnv: false,
      timeout: 25000,
      maxBuffer: 1024 * 1024,
      ...(body ? { input: JSON.stringify(body) } : {}),
    },
  );
  return JSON.parse(stdout);
}
export const gitlabApi = {
  async owner() {
    try {
      return z.object({ owner: gitlabSlugSchema }).parse(await api("user", "{owner:.username}"))
        .owner;
    } catch {
      throw new WorkflowConflictError(
        "無法連線 GitLab。請管理員確認主機已安裝支援 API 篩選與 Git 憑證助手的 glab 並使用系統鑰匙圈登入 gitlab.com。",
      );
    }
  },
  async list(page: number) {
    const result = await api(
      "projects?membership=true&order_by=last_activity_at&sort=desc&per_page=30&page=" + page,
      "[.[] | {source:.path_with_namespace, visibility:.visibility}]",
    );
    const rows = z
      .array(z.object({ source: z.string(), visibility }))
      .max(30)
      .parse(result);
    return {
      repos: rows
        .filter((row) => gitlabProjectSchema.safeParse(row.source).success)
        .map((row) => ({ source: row.source, private: row.visibility !== "public" })),
      more: rows.length === 30,
    };
  },
  async create(name: string, privateRepo: boolean) {
    const result = await api(
      "projects",
      "{destination:.path_with_namespace, visibility:.visibility, branch:.default_branch, empty:.empty_repo}",
      {
        name,
        path: name,
        visibility: privateRepo ? "private" : "public",
        initialize_with_readme: false,
      },
    );
    const created = z
      .object({
        destination: gitlabProjectSchema,
        visibility: z.enum(["private", "public"]),
        branch: z.string().min(1).nullable(),
        empty: z.literal(true),
      })
      .parse(result);
    // An empty GitLab project can have no default branch until the first push.
    return {
      destination: created.destination,
      private: created.visibility === "private",
      branch: created.branch ?? "main",
    };
  },
};
