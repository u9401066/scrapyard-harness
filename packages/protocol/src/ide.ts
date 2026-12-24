// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

export const ideLocationSchema = z.enum(["local", "remote"]);
export const ideToolSchema = z.enum(["diagnostics", "navigation", "refactor", "patch", "command"]);
export const ideLanguageSchema = z.enum([
  "python",
  "javascript",
  "typescript",
  "rust",
  "go",
  "java",
  "c",
  "cpp",
  "csharp",
  "ruby",
  "php",
  "kotlin",
  "swift",
  "vue",
  "svelte",
  "html",
  "css",
  "json",
  "yaml",
  "shellscript",
]);
export type IdeTool = z.infer<typeof ideToolSchema>;
export type IdeLanguage = z.infer<typeof ideLanguageSchema>;

const extensions = new Map<string, IdeLanguage>();
for (const [language, suffixes] of Object.entries({
  python: "py pyi pyw",
  javascript: "js jsx cjs mjs",
  typescript: "ts tsx mts cts",
  rust: "rs",
  go: "go",
  java: "java",
  c: "c",
  cpp: "cpp cc cxx hpp hxx",
  csharp: "cs",
  ruby: "rb",
  php: "php",
  kotlin: "kt kts",
  swift: "swift",
  vue: "vue",
  svelte: "svelte",
  html: "html htm",
  css: "css",
  json: "json",
  yaml: "yml yaml",
  shellscript: "sh bash",
} satisfies Record<IdeLanguage, string>)) {
  for (const suffix of suffixes.split(" "))
    extensions.set(suffix, ideLanguageSchema.parse(language));
}

// A suffix is a routing hint. The editor still verifies the real path before any operation.
export function ideLanguageForFile(name: string): IdeLanguage | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1];
  return extension ? extensions.get(extension.toLowerCase()) : undefined;
}
const count = z.number().int().nonnegative();
export const ideProfileSchema = z.strictObject({
  tools: z
    .array(ideToolSchema)
    .min(1)
    .max(ideToolSchema.options.length)
    .refine((items) => new Set(items).size === items.length),
  languages: z
    .array(ideLanguageSchema)
    .max(ideLanguageSchema.options.length)
    .refine((items) => new Set(items).size === items.length),
});
export type IdeProfile = z.infer<typeof ideProfileSchema>;

export const ideNodeSchema = ideProfileSchema.extend({
  key: z.uuid(),
  location: ideLocationSchema,
  latencyMs: count.nullable(),
  active: ideToolSchema.nullable(),
  last: z
    .strictObject({
      tool: ideToolSchema,
      outcome: z.enum(["succeeded", "failed", "unknown"]),
      ms: count,
    })
    .nullable(),
});
export type IdeNode = z.infer<typeof ideNodeSchema>;
export const ideSyncRequestSchema = z.strictObject({ target: z.uuid().optional() });
export const ideCheckRequestSchema = ideSyncRequestSchema.extend({
  language: ideLanguageSchema.optional(),
});
export type IdeCheckRequest = z.infer<typeof ideCheckRequestSchema>;
export const ideCheckResultSchema = z.strictObject({
  key: z.uuid(),
  files: count,
  errors: count,
  warnings: count,
  ms: count,
});
export type IdeCheckResult = z.infer<typeof ideCheckResultSchema>;

// Only anonymous, current-session tickets and bounded capability labels belong in browser state.
export const idePresenceSchema = z
  .strictObject({
    viewers: count,
    remoteViewers: count,
    node: ideLocationSchema.nullable(),
    pool: z.array(ideNodeSchema).optional(),
  })
  .refine(({ viewers, remoteViewers, node, pool }) => {
    if (
      remoteViewers > viewers ||
      (node === "remote" && !remoteViewers) ||
      (node === "local" && viewers === remoteViewers)
    )
      return false;
    if (!pool) return true;
    const remote = pool.filter((entry) => entry.location === "remote").length;
    return (
      remote <= remoteViewers &&
      pool.length - remote <= viewers - remoteViewers &&
      new Set(pool.map((entry) => entry.key)).size === pool.length &&
      (!pool.length || pool.some((entry) => entry.location === node))
    );
  });
export type IdePresence = z.infer<typeof idePresenceSchema>;

// A workspace view can join these ephemeral records to its authorized session
// catalog. The fleet itself never carries titles, paths or task contents.
export const ideFleetSchema = z.strictObject({
  sessions: z
    .array(
      z.strictObject({
        sessionId: z.uuid(),
        presence: idePresenceSchema.refine((p) => p.viewers > 0),
      }),
    )
    .refine((rows) => new Set(rows.map((row) => row.sessionId)).size === rows.length),
});
export type IdeFleet = z.infer<typeof ideFleetSchema>;
