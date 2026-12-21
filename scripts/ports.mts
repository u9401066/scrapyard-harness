// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
import { z } from "zod";
import { clientFlows, ideFlows } from "../apps/chat-ui/scripts/port-coverage.ts";
import { orcaRelease } from "../apps/chat-ui/src/lib/server/orca.ts";
import { ideBrowserTest, type selectChecks } from "./staged.mts";

const ledgerPath = "references/upstreams.yaml";
const text = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !/^(?:todo|tbd|n\/a|待補|-+)$/i.test(value));
const id = z.string().regex(/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/);
const revision = z.string().regex(/^[0-9a-f]{40}$/);
const version = z.string().regex(/^\d+\.\d+\.\d+$/);
const local = z.string().regex(/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\/?$/);
const capability = z.strictObject({
  upstream: text,
  retained: text,
  tests: z
    .array(id)
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, "Duplicate regression"),
});
const gap = z.strictObject({ difference: text, acceptance: text, closed_by: id.optional() });
const entry = z.object({
  name: text,
  repository: z.url({ protocol: /^https$/ }),
  license: text,
  source_policy: text,
  extraction_scope: z.array(text).min(1),
  current_adaptation: z.union([local, z.array(local).min(1)]).transform((path) => [path].flat()),
  contract: z.strictObject({ input: text, output: text, roles: text, permissions: text }),
  capabilities: z
    .record(id, capability)
    .refine((map) => Object.keys(map).length > 0, "Missing capability"),
  gaps: z.record(id, gap),
  gap_review: text.optional(),
});
const source = entry.extend({ revision });
const ledger = z.strictObject({
  version: z.literal(2),
  mode: z.literal("reference-only-with-authorized-ui-imports"),
  note: text,
  web_client: source.extend({
    license: z.literal("Apache-2.0"),
    source_policy: z.literal("modified-source-with-license-and-attribution"),
    notice: z.literal("apps/chat-ui/NOTICE.scrapyard"),
  }),
  mobile_ui: source.extend({
    license: z.literal("MIT"),
    source_policy: z.literal("selected-source-and-svelte-ports-with-mit-license"),
    notice: z.literal("apps/chat-ui/src/lib/orca-mobile/LICENSE"),
    source_map: z.literal("apps/chat-ui/src/lib/orca-mobile/README.md"),
    copyright: z.literal("Copyright (c) 2026 Lovecast Inc."),
  }),
  runtime_dependencies: z.array(
    entry.extend({
      package: text,
      version,
      declaration: local.optional(),
      source_policy: z.literal("npm-dependency"),
    }),
  ),
  references: z.array(
    source.extend({
      revision: z.union([revision, z.string().regex(/^arXiv:\d{4}\.\d{4,5}v[1-9]\d*$/)]),
      source_policy: z.enum([
        "reference-only",
        "public-reference-only-no-copy",
        "Apache-2.0-npm-dependency-no-source-copy",
        "no-binary-bundle-no-source-copy",
        "external-benchmark-only-no-copy",
        "external-renderer-no-source-copy",
      ]),
      packages: z.record(text, version).optional(),
      side_chat: z.object({ revision, local_scope: text }).optional(),
      compatibility_review: z.object({ revision, runtime_target: version }).optional(),
    }),
  ),
});
type Ledger = z.infer<typeof ledger>;

function entries(data: Ledger) {
  return [data.web_client, data.mobile_ui, ...data.runtime_dependencies, ...data.references];
}

export function parseLedger(raw: string) {
  const result = ledger.safeParse(parse(raw, { maxAliasCount: 0 }));
  if (!result.success) throw new Error(ledgerPath + "\n" + z.prettifyError(result.error));
  const names = new Set<string>(),
    ids = new Set<string>();
  for (const item of entries(result.data)) {
    if (
      "revision" in item &&
      item.revision.startsWith("arXiv:") &&
      (item.repository !== "https://arxiv.org/abs/" + item.revision.slice(6) ||
        item.source_policy !== "reference-only")
    )
      throw new Error("Paper pins require the exact versioned arXiv URL and reference-only policy");
    if (names.has(item.name)) throw new Error("Duplicate source " + item.name);
    names.add(item.name);
    if (!Object.keys(item.gaps).length && !item.gap_review)
      throw new Error("Explain the empty gap inventory for " + item.name);
    for (const key of [...Object.keys(item.capabilities), ...Object.keys(item.gaps)]) {
      if (ids.has(key)) throw new Error("Duplicate capability or gap " + key);
      ids.add(key);
    }
    for (const [key, value] of Object.entries(item.gaps)) {
      if (value.closed_by && !item.capabilities[value.closed_by])
        throw new Error("Missing capability closing " + key);
    }
  }
  return result.data;
}

// Keep stable identities through upstream revisions, test renames and file moves.
export function preservePorts(previous: Ledger, next: Ledger) {
  const current = new Map(entries(next).map((item) => [item.name, item]));
  for (const before of entries(previous)) {
    const after = current.get(before.name);
    if (!after) throw new Error("Removed source " + before.name);
    for (const [key, value] of Object.entries(before.capabilities)) {
      for (const test of value.tests) {
        if (!after.capabilities[key]?.tests.includes(test))
          throw new Error("Removed capability or regression " + key + " / " + test);
      }
    }
    for (const key of Object.keys(before.gaps))
      if (!after.gaps[key]) throw new Error("Keep the gap and set closed_by when resolved: " + key);
  }
}

export function verifyProvenance(data: Ledger, files: Set<string>, read: (path: string) => string) {
  const { web_client: web, mobile_ui: mobile } = data;
  const notice = read(web.notice);
  for (const ui of [web, mobile]) {
    if (!notice.includes("Upstream: " + ui.repository + "\nBase revision: " + ui.revision))
      throw new Error("Update the UI notice for " + ui.name);
  }
  const mit = read(mobile.notice);
  const sourceMap = read(mobile.source_map);
  const root = "apps/chat-ui/src/lib/orca-mobile/";
  const mapped = new Set(
    sourceMap
      .split("\n")
      .filter((line) => line.startsWith("| `"))
      .flatMap((line) =>
        [...(line.split("|")[1] ?? "").matchAll(/`([^`]+)`/g)].map((m) => root + m[1]),
      ),
  );
  for (const path of files) {
    if (
      path.startsWith(root) &&
      /\.(ts|svelte)$/.test(path) &&
      !path.endsWith(".test.ts") &&
      !mapped.has(path)
    )
      throw new Error("Missing Orca file provenance: " + path);
  }
  for (const path of mapped)
    if (!files.has(path)) throw new Error("Stale Orca file provenance: " + path);
  if (
    !read("apps/chat-ui/LICENSE").includes("Apache License") ||
    !mit.includes(mobile.copyright) ||
    !mit.includes("Permission is hereby granted") ||
    !mit.includes("THE SOFTWARE IS PROVIDED") ||
    !sourceMap.includes(mobile.revision)
  )
    throw new Error("Missing UI license, attribution or source map revision");

  const lock = JSON.parse(read("package-lock.json")).packages;
  const deps = JSON.parse(read("packages/server/package.json")).dependencies;
  function checkPackage(name: string, expected: string) {
    if (
      !deps[name] ||
      lock["node_modules/" + name]?.version !== expected ||
      lock["packages/server"]?.dependencies?.[name] !== deps[name]
    )
      throw new Error("Dependency version drift for " + name);
  }
  for (const item of data.runtime_dependencies) {
    checkPackage(item.package, item.version);
    if (item.declaration && !files.has(item.declaration))
      throw new Error("Missing declaration " + item.declaration);
  }
  for (const item of data.references) {
    if (
      item.source_policy === "external-renderer-no-source-copy" &&
      (item.repository !== "https://github.com/u9401066/orca" ||
        item.license !== "MIT" ||
        !notice.includes(
          item.repository + "\nRevision " + item.revision + ", tag " + orcaRelease.tag + ".",
        ))
    )
      throw new Error("Update the external renderer release, revision and license notice together");
    if (
      item.source_policy === "Apache-2.0-npm-dependency-no-source-copy" &&
      !Object.keys(item.packages ?? {}).length
    )
      throw new Error("Missing packages for " + item.name);
    for (const [name, pin] of Object.entries(item.packages ?? {})) checkPackage(name, pin);
  }
  for (const item of entries(data)) {
    for (const path of item.current_adaptation) {
      if (
        !files.has(path) &&
        ![...files].some((file) => file.startsWith(path.replace(/\/?$/, "/")))
      )
        throw new Error("Missing implementation for " + item.name + ": " + path);
    }
  }
}

const testFile =
  /^(?:packages\/(?:client|kernel|plugins|server|vscode-client)\/tests|apps\/chat-ui\/src)\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.test\.ts$/;
export function indexRegressions(data: Ledger, files: Set<string>, read: (path: string) => string) {
  const cases = new Map<string, string>();
  for (const path of files) {
    if (!testFile.test(path)) continue;
    for (const match of read(path).matchAll(/^\s*(?:it|test)\(\s*["']\[([\w.]+)\] /gm)) {
      const key = match[1]!;
      if (cases.has(key)) throw new Error("Duplicate regression ID " + key);
      if (
        path.startsWith("apps/") !== clientFlows.includes(key) ||
        (path === ideBrowserTest) !== ideFlows.includes(key)
      )
        throw new Error("Incorrect browser registration for " + key);
      cases.set(key, path);
    }
  }
  const required = new Set([...clientFlows, ...ideFlows]);
  for (const item of entries(data)) {
    for (const [key, capability] of Object.entries(item.capabilities)) {
      for (const test of capability.tests) {
        if (!cases.has(test))
          throw new Error("Missing or skipped regression " + test + " for " + key);
        required.delete(test);
      }
    }
  }
  if (required.size) throw new Error("Unmapped browser flows: " + [...required].join(", "));
  return cases;
}

function git(...args: string[]) {
  return execFileSync("git", args, { encoding: "utf8" });
}

export function checkPorts(dirty = new Set<string>()) {
  const files = new Set(git("ls-files", "-z").split("\0").filter(Boolean));
  function read(path: string) {
    if (!files.has(path)) throw new Error("Expected tracked evidence: " + path);
    // During pre-commit unrelated edits must not mask a missing staged case.
    if (dirty.has(path)) return git("show", ":" + path);
    let prefix = "";
    for (const part of path.split("/")) {
      prefix = prefix ? prefix + "/" + part : part;
      if (lstatSync(prefix).isSymbolicLink()) throw new Error("Refusing symlink " + prefix);
    }
    if (!lstatSync(path).isFile()) throw new Error("Expected regular file " + path);
    return readFileSync(path, "utf8");
  }
  const data = parseLedger(read(ledgerPath));
  const base = git("show", "HEAD:" + ledgerPath);
  // The v1 inventory predates stable capability and regression IDs.
  if (!base.startsWith("version: 1\n")) preservePorts(parseLedger(base), data);
  verifyProvenance(data, files, read);
  const cases = indexRegressions(data, files, read);
  const sources = entries(data);
  const capabilities = sources.flatMap((item) => Object.values(item.capabilities));
  const gaps = sources.flatMap((item) => Object.values(item.gaps)).filter((gap) => !gap.closed_by);
  const ids = new Set(capabilities.flatMap((value) => value.tests));
  console.log(
    "Verified " +
      sources.length +
      " sources, " +
      capabilities.length +
      " capabilities, " +
      gaps.length +
      " open gaps and " +
      ids.size +
      " regression IDs.",
  );
  return { sources, cases };
}

// Extend the existing staged plan. Directory-wide Web imports use the
// narrower component rules in staged.mts, individual adapters select by path.
export function selectPortTests(
  plan: ReturnType<typeof selectChecks>,
  paths: string[],
  { sources, cases }: ReturnType<typeof checkPorts>,
) {
  const suites = new Set(plan.tests),
    flows = new Set(plan.flows);
  const mapped = new Set<string>();
  for (const source of sources) {
    const affected = source.current_adaptation.some((path) => paths.includes(path));
    for (const capability of Object.values(source.capabilities)) {
      for (const key of capability.tests) {
        mapped.add(key);
        const file = cases.get(key)!;
        if (!(plan.allPorts || affected || paths.includes(file))) continue;
        if (clientFlows.includes(key)) flows.add(key);
        else suites.add(file);
      }
    }
  }
  plan.tests = [...suites];
  plan.flows = [...flows];
  return [...mapped].filter((key) => suites.has(cases.get(key)!) && !ideFlows.includes(key));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { sources, cases } = checkPorts();
  if (process.argv.includes("--list")) {
    for (const item of sources) {
      const pin = "revision" in item ? item.revision : item.version;
      console.log("\n" + item.name + " · " + item.license + " · " + pin);
      console.log("  " + item.repository + " · " + item.source_policy);
      if ("side_chat" in item && item.side_chat)
        console.log("  Side Chat  " + item.side_chat.revision + " · " + item.side_chat.local_scope);
      if ("compatibility_review" in item && item.compatibility_review)
        console.log(
          "  規格核對  " +
            item.compatibility_review.revision +
            " · " +
            item.compatibility_review.runtime_target,
        );
      console.log("  取用範圍  " + item.extraction_scope.join("、"));
      console.log("  本地實作  " + item.current_adaptation.join("、"));
      console.log("  輸入輸出  " + item.contract.input + " → " + item.contract.output);
      console.log("  角色權限  " + item.contract.roles + " · " + item.contract.permissions);
      for (const [key, capability] of Object.entries(item.capabilities)) {
        console.log("  " + key + "  " + capability.upstream + " → " + capability.retained);
        for (const test of capability.tests) console.log("    [" + test + "] " + cases.get(test));
      }
      for (const [key, gap] of Object.entries(item.gaps)) {
        if (!gap.closed_by)
          console.log("  ? " + key + "  " + gap.difference + " → " + gap.acceptance);
      }
    }
  }
}
