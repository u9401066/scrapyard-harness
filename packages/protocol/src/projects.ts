// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

const repoId = z
  .string()
  .min(1)
  .max(500)
  .refine(
    (id) =>
      id.trim() === id &&
      !id.includes("\\") &&
      Array.from(id).every((c) => c.charCodeAt(0) >= 32) &&
      id.split("/").every((part) => part && !part.startsWith(".")),
  );
const revision = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const ref = z.string().min(1).max(500);
const base = z.enum(["head", "upstream"]);
const version = { id: z.string().uuid(), version: z.number().int().positive() };
const selection = {
  name: z.string().trim().min(1).max(60),
  repoIds: z
    .array(repoId)
    .min(1)
    .max(20)
    .refine((ids) => new Set(ids).size === ids.length),
  base,
  pins: z
    .array(z.object({ repoId, sha: revision }).strict())
    .min(1)
    .max(20)
    .optional(),
};
function coversSelection({
  repoIds,
  pins,
}: {
  repoIds: string[];
  pins?: { repoId: string }[] | undefined;
}) {
  return !pins || (pins.length === repoIds.length && pins.every((p, i) => p.repoId === repoIds[i]));
}
export const projectGroupSchema = z
  .object({ ...version, ...selection })
  .strict()
  .refine(coversSelection);
export type ProjectGroup = z.infer<typeof projectGroupSchema>;
export const groupRequestSchema = z.union([
  projectGroupSchema,
  z.object(selection).strict().refine(coversSelection),
  z.object({ ...version, remove: z.literal(true) }).strict(),
]);
export const projectSyncSchema = z
  .object({
    approved: z.literal(true),
    projects: z
      .array(z.object({ repoId, branch: ref, upstream: ref }).strict())
      .min(1)
      .max(20)
      .refine((items) => new Set(items.map((i) => i.repoId)).size === items.length),
  })
  .strict();
export const projectOpenSchema = z
  .object({
    repoId,
    base,
    sha: revision,
    sessionId: z.string().uuid().optional(),
    template: z.object(version).strict().optional(),
  })
  .strict();
export type ProjectOpen = z.infer<typeof projectOpenSchema>;
export const environmentRequestSchema = projectOpenSchema
  .omit({ sessionId: true })
  .extend({
    approved: z.literal(true),
    downloads: z.boolean(),
  })
  .strict();
export const environmentCheckSchema = z
  .object({
    sha: revision,
    stage: z.enum([
      "snapshot",
      "recipe",
      "cache",
      "runtime",
      "install",
      "build",
      "test",
      "timeout",
      "passed",
    ]),
    image: z.string(),
    lockHash: z.string().nullable(),
    dependencies: z.number().int().nonnegative(),
    downloads: z.boolean(),
    at: z.number().int(),
    ms: z.number().int().nonnegative(),
  })
  .strict();
export type EnvironmentCheck = z.infer<typeof environmentCheckSchema>;
export type ProjectSyncResult = { repoId: string; ok: boolean; message: string };
export type ProjectSyncReceipt = { ok: boolean; message: string; at: number };
export type ProjectStatus = {
  provider?: "local" | ProjectProvider | "other";
  source?: string;
  checks?: EnvironmentCheck[];
  lastSync: ProjectSyncReceipt | null;
  repoId: string;
  head: string | null;
  branch: string | null;
  dirty: boolean;
  upstream: string | null;
  remoteHead: string | null;
  ahead: number;
  behind: number;
  setup: string[];
  remoteSetup: string[];
  manifest: boolean;
  remoteManifest: boolean;
  error: string | null;
};
export type ProjectCatalog = {
  connectors?: { github: boolean; gitlab: boolean };
  environment: {
    node: string;
    runtime: { image: string; available: boolean };
    git: string | null;
    npm: string | null;
    root: boolean;
    data: boolean;
    provider: string;
    profile: string;
    workers: number;
  };
  groups: ProjectGroup[];
  projects: ProjectStatus[];
};

// Project sources are human workspace actions. They are not model tools.
// Exclude credential-like path segments before a host URL is constructed.
// This same check also runs before writing an uploaded or exported snapshot.
export function hasProjectCredential(text: string) {
  return (
    /(?:gl(?:pat|oas|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat)-|_gitlab_session=)[a-zA-Z0-9_.-]{12,}|gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{40,}/.test(
      text,
    ) || /https?:\/\/[^/\s@]+@(?:github|gitlab)\.com\b/i.test(text)
  );
}
export const projectNameSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/)
  .refine(
    (name) =>
      !hasProjectCredential(name) &&
      !/^(?:node_modules|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)|\.git$|\.$/i.test(name),
  );
export const githubProjectSchema = z
  .string()
  .max(140)
  .refine((value) => {
    const [owner, name, ...more] = value.split("/");
    return (
      !more.length &&
      !hasProjectCredential(value) &&
      !!owner &&
      /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(owner) &&
      projectNameSchema.safeParse(name).success
    );
  });
export const projectProviderSchema = z.enum(["github", "gitlab"]);
export type ProjectProvider = z.infer<typeof projectProviderSchema>;
// Only slash-separated slugs cross the API. Neither provider accepts a URL,
// ref, credential, redirect or alternate host from the browser.
export const gitlabSlugSchema = z
  .string()
  .max(255)
  .regex(/^[a-zA-Z0-9](?:[._-]?[a-zA-Z0-9])*$/)
  .refine((value) => !hasProjectCredential(value) && !/\.(?:git|atom)$/i.test(value));
export const gitlabProjectSchema = z
  .string()
  .max(512)
  .refine((value) => {
    if (value.length > 512) return false;
    const parts = value.split("/");
    return parts.length >= 2 && parts.every((part) => gitlabSlugSchema.safeParse(part).success);
  });
const provider = projectProviderSchema.optional();
const validPath = (value: string, host?: ProjectProvider) =>
  (host === "gitlab" ? gitlabProjectSchema : githubProjectSchema).safeParse(value).success;
export const projectLimits = { files: 1000, bytes: 16 * 1024 * 1024, batch: 512 * 1024 };
export function portableProjectPath(name: string) {
  return (
    name.length > 0 &&
    name.length <= 512 &&
    !hasProjectCredential(name) &&
    name
      .split("/")
      .every(
        (part) =>
          !!part &&
          part.length <= 200 &&
          part.trim() === part &&
          !part.endsWith(".") &&
          (!part.startsWith(".") ||
            [".gitignore", ".editorconfig", ".prettierignore", ".dockerignore"].includes(part)) &&
          !/[\\:*?"<>|]/.test(part) &&
          !Array.from(part).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) &&
          !/^(?:node_modules|dist|build|coverage|vendor|__pycache__|target|credentials.*|secrets?(?:\..*)?|id_(?:rsa|ed25519|ecdsa|dsa).*|.*\.(?:key|pem|crt|der|jks|pfx|p12|kdbx|sqlite3?|db)|(?:aux|nul|prn|con|com\d|lpt\d)(?:\..*)?)$/i.test(
            part,
          ),
      )
  );
}
const proof = z.string().uuid();
const approved = z.literal(true);
const name = projectNameSchema;
const visibility = z.enum(["private", "public"]);
export const projectSourceSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("demo"), name, approved }).strict(),
  z
    .object({
      action: z.literal("begin"),
      name,
      approved,
      count: z.number().int().min(1).max(projectLimits.files),
      bytes: z.number().int().min(0).max(projectLimits.bytes),
    })
    .strict(),
  z
    .object({
      action: z.literal("batch"),
      proof,
      files: z
        .array(
          z
            .object({
              path: z.string().refine(portableProjectPath),
              data: z.string().max(700000).base64(),
            })
            .strict(),
        )
        .min(1)
        .max(100),
    })
    .strict(),
  z.object({ action: z.literal("cancel"), provider, proof }).strict(),
  z.object({ action: z.literal("finish"), proof }).strict(),
  z
    .object({
      action: z.literal("clone"),
      provider,
      name,
      source: z.string(),
      approved,
      proof: proof.optional(),
    })
    .strict()
    .refine((req) => validPath(req.source, req.provider)),
  z.object({ action: z.literal("connect"), provider, approved }).strict(),
  z
    .object({ action: z.literal("repos"), provider, proof, page: z.number().int().min(1).max(100) })
    .strict(),
  z
    .object({
      action: z.literal("preview"),
      provider,
      proof,
      repoId,
      sha: revision,
      sessionId: z.string().uuid().optional(),
      name,
      visibility,
    })
    .strict()
    .refine((req) => req.provider !== "gitlab" || gitlabSlugSchema.safeParse(req.name).success),
  z
    .object({
      action: z.literal("publish"),
      provider,
      proof,
      approved,
      confirm: z.string(),
      visibility,
    })
    .strict()
    .refine((req) => validPath(req.confirm, req.provider)),
]);
export type ProjectSourceRequest = z.infer<typeof projectSourceSchema>;
export type ProjectChallenge = {
  code: string;
  proof: string;
  expires: number;
  provider?: ProjectProvider;
};
export type ProjectAccount = {
  provider?: ProjectProvider;
  owner: string;
  repos: { source: string; private: boolean }[];
  more: boolean;
};
export type ProjectPreview = ProjectChallenge & {
  destination: string;
  visibility: "public" | "private";
  sha: string;
  paths: string[];
  excluded: number;
  bytes: number;
};
export const projectReviewRequestSchema = z.strictObject({
  provider,
  code: z.string().regex(/^[A-F0-9]{12}$/),
});
export const projectDecisionSchema = projectReviewRequestSchema.extend({ approved: z.boolean() });
export const githubReviewSchema = z.discriminatedUnion("action", [
  z
    .object({ action: z.literal("connect"), provider, owner: z.string() })
    .strict()
    .refine((req) =>
      req.provider === "gitlab"
        ? gitlabSlugSchema.safeParse(req.owner).success
        : /^[a-zA-Z0-9-]{1,39}$/.test(req.owner),
    ),
  z
    .object({
      action: z.literal("publish"),
      provider,
      destination: z.string(),
      visibility,
      repoId,
      sha: revision,
      count: z.number().int().positive(),
    })
    .strict()
    .refine((req) => validPath(req.destination, req.provider)),
]);
export type GithubReview = z.infer<typeof githubReviewSchema>;
