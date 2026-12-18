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
