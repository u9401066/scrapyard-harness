// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { EnvironmentCheck, WorkEnvironment } from "@scrapyard/protocol";
import { execa } from "execa";
import { z } from "zod";

// The server operator provisions this exact local image. Never mount the original
// checkout, Docker socket, credential store, host npm configuration or user cache.
export const nodeImage =
  "node@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8";
const MiB = 1024 * 1024;
const sha = (body: Buffer) => createHash("sha256").update(body).digest("hex");
type Stage = EnvironmentCheck["stage"];
export type Snapshot = Map<string, Buffer>;
const skip =
  /^(?:\.git|\.env.*|\.npmrc|\.yarnrc.*|\.netrc|\.pypirc|\.ssh|\.aws|\.gnupg|\.docker|\.kube|\.git-credentials|\.gitconfig|\.config|credentials.*|secrets?(\..*)?|id_(rsa|ed25519|dsa|ecdsa).*|.*\.(?:pem|p12|key|pfx)|node_modules)$/i;
function safe(name: string) {
  const parts = name.split("/");
  if (
    !name ||
    name.length > 1024 ||
    name.includes("\\") ||
    Array.from(name).some((c) => c.charCodeAt(0) < 32) ||
    parts.some((p) => ["", ".", ".."].includes(p))
  )
    throw Error("Invalid path");
  return !parts.some((p) => skip.test(p));
}

export async function committedFiles(
  repo: string,
  revision: string,
  include?: (name: string, executable: boolean) => boolean,
): Promise<Snapshot> {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) throw Error("Invalid commit");
  const opts = {
    cwd: repo,
    env: { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0" },
    timeout: 15000,
    maxBuffer: 34 * MiB,
  };
  const { stdout } = await execa("git", ["ls-tree", "-rlz", revision], opts);
  const entries: { name: string; hash: string; bytes: number }[] = [];
  let total = 0;
  for (const line of stdout.split("\0")) {
    if (!line) continue;
    const match = /^(100644|100755) blob ([a-f0-9]+) +(\d+)\t(.+)$/u.exec(line);
    if (!match) throw Error("Only regular committed files are supported");
    const [, , hash, size, name] = match;
    if (!name || !hash || name.includes("\uFFFD")) throw Error("Invalid filename");
    if ((include && !include(name, match[1] === "100755")) || !safe(name)) continue;
    total += Number(size);
    if (total > 32 * MiB || entries.length >= 10000) throw Error("Snapshot too large");
    entries.push({ name, hash, bytes: Number(size) });
  }
  if (!entries.length) throw Error("Empty snapshot");
  const raw = await execa("git", ["cat-file", "--batch"], {
    ...opts,
    encoding: "buffer",
    stripFinalNewline: false,
    input: entries.map((e) => e.hash + "\n").join(""),
  });
  const data = Buffer.from(raw.stdout);
  const files: Snapshot = new Map();
  let offset = 0;
  for (const { name, hash, bytes } of entries) {
    const end = data.indexOf(10, offset);
    if (
      end < 0 ||
      data.toString("ascii", offset, end) !== hash + " blob " + bytes ||
      data[end + 1 + bytes] !== 10
    )
      throw Error("Unexpected snapshot");
    files.set(name, data.subarray(end + 1, end + 1 + bytes));
    offset = end + 2 + bytes;
  }
  return files;
}

type Profile = Pick<WorkEnvironment, "recipe" | "seconds">;
const packageFile = z.object({
  scripts: z.object({ build: z.string().min(1), test: z.string().min(1) }),
});
const lockFile = z.object({
  lockfileVersion: z.union([z.literal(2), z.literal(3)]),
  packages: z.record(
    z.string(),
    z.object({
      resolved: z.string().optional(),
      integrity: z.string().optional(),
      link: z.boolean().optional(),
    }),
  ),
});
export function archives(lock: Buffer) {
  const packages = lockFile.parse(JSON.parse(lock.toString())).packages;
  const sources = new Map<string, string>();
  for (const [name, entry] of Object.entries(packages)) {
    if (!name.split("/").includes("node_modules")) continue;
    if (
      entry.link &&
      entry.resolved &&
      Object.hasOwn(packages, entry.resolved) &&
      safe(entry.resolved)
    )
      continue;
    if (
      !entry.resolved ||
      !/^https:\/\/registry\.npmjs\.org\/(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+\/-\/[a-z0-9_+.-]+\.tgz$/i.test(
        entry.resolved,
      ) ||
      !entry.integrity ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity)
    )
      throw Error("Unsupported npm source");
    const hex = Buffer.from(entry.integrity.slice(7), "base64").toString("hex");
    sources.set(hex, entry.resolved);
  }
  if (sources.size > 1500) throw Error("Too many archives");
  return sources;
}

async function prepare(
  cacheDir: string,
  root: string,
  downloads: boolean,
  sources: Map<string, string>,
) {
  const cache = path.join(cacheDir, "npm-sha512");
  await fs.mkdir(cache, { recursive: true, mode: 0o700 });
  if (!(await fs.lstat(cache)).isDirectory()) throw Error("Unsafe cache");
  const signal = AbortSignal.timeout(60_000);
  let total = 0;
  const next = sources.entries();
  async function worker() {
    for (const [hex, url] of next) {
      signal.throwIfAborted();
      const cached = path.join(cache, hex);
      let bytes: Buffer;
      let fresh = false;
      try {
        const fd = await fs.open(
          cached,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const stat = await fd.stat();
          if (!stat.isFile() || stat.size > 24 * MiB) throw Error("Invalid local archive");
          bytes = await fd.readFile();
        } finally {
          await fd.close();
        }
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT" && downloads))
          throw error;
        const res = await fetch(url, { redirect: "error", signal });
        if (!res.ok || !res.body) throw Error("Archive download failed");
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = res.body.getReader();
        while (true) {
          const { done, value: chunk } = await reader.read();
          if (done) break;
          size += chunk.byteLength;
          if (size > 24 * MiB) {
            await reader.cancel();
            throw Error("Archive too large");
          }
          chunks.push(chunk);
        }
        bytes = Buffer.concat(chunks);
        fresh = true;
      }
      total += bytes.length;
      if (total > 128 * MiB || createHash("sha512").update(bytes).digest("hex") !== hex)
        throw Error("Invalid archive");
      if (fresh) {
        const tmp = cached + "." + randomUUID();
        await fs.writeFile(tmp, bytes, { flag: "wx", mode: 0o600 });
        await fs.rename(tmp, cached);
      }
      const dir = path.join(
        root,
        "cache/_cacache/content-v2/sha512",
        hex.slice(0, 2),
        hex.slice(2, 4),
      );
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, hex.slice(4)), bytes, { flag: "wx" });
    }
  }
  const results = await Promise.allSettled(Array.from({ length: 4 }, worker));
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

const command = (profile?: Profile) =>
  [
    "mkdir /tmp/project && cp -R /input/project/. /tmp/project/ && cp -R /input/cache /tmp/cache && cd /tmp/project || exit 40",
    "npm ci --offline --ignore-scripts --no-audit --no-fund || exit 41",
    ...(profile?.recipe === "test" ? [] : ["npm run build || exit 42"]),
    "npm test || exit 43",
  ].join("\n");
const docker = ["--host=unix:///var/run/docker.sock"];
// Readiness is advisory. Never pull an image or use the operator's Docker configuration.
export async function nodeRuntime() {
  const home = await fs.mkdtemp(path.join(tmpdir(), "scrapyard-probe-"));
  try {
    const result = await execa(
      "docker",
      [...docker, "image", "inspect", "--format={{.Id}}", nodeImage],
      {
        reject: false,
        timeout: 2500,
        forceKillAfterDelay: 1000,
        extendEnv: false,
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home },
      },
    );
    return {
      image: nodeImage,
      available: result.exitCode === 0 && /^sha256:[a-f0-9]{64}$/.test(result.stdout),
    };
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
}
export function dockerArguments(root: string, id: string, profile?: Profile) {
  const uid = process.getuid?.() || 1000;
  const gid = process.getgid?.() || 1000;
  if (root.includes(",")) throw Error("Invalid staging path");
  return [
    ...docker,
    "run",
    "--pull=never",
    "--rm",
    "--init",
    "--name",
    id,
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--log-driver=none",
    "--pids-limit=100",
    "--memory=1536m",
    "--cpus=2",
    "--user",
    uid + ":" + gid,
    "--tmpfs=/tmp:rw,nosuid,nodev,exec,size=1152m,mode=1777",
    "--mount",
    "type=bind,src=" + root + ",dst=/input,readonly",
    "--env",
    "HOME=/tmp",
    "--env",
    "npm_config_cache=/tmp/cache",
    "--env",
    "npm_config_offline=true",
    "--workdir=/tmp",
    nodeImage,
    "timeout",
    "-k",
    "3s",
    (profile?.seconds ?? 90) + "s",
    "sh",
    "-c",
    command(profile),
  ];
}

async function run(root: string, profile?: Profile): Promise<Stage> {
  const id = "scrapyard-check-" + randomUUID();
  const opts = {
    reject: false as const,
    extendEnv: false,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root },
    stdout: "ignore" as const,
    stderr: "ignore" as const,
  };
  const result = await execa("docker", dockerArguments(root, id, profile), {
    ...opts,
    timeout: 105000,
    forceKillAfterDelay: 2000,
  });
  if (result.timedOut || result.signal) {
    const cleanup = await execa("docker", [...docker, "rm", "-f", id], { ...opts, timeout: 8000 });
    if (cleanup.exitCode !== 0) return "runtime";
    return "timeout";
  }
  switch (result.exitCode) {
    case 0:
      return "passed";
    case 41:
      return "install";
    case 42:
      return "build";
    case 43:
      return "test";
    case 124:
    case 137:
      return "timeout";
    default:
      return "runtime";
  }
}

export async function verifyNodeProject(
  read: () => Promise<Snapshot>,
  options: { sha: string; cacheDir: string; downloads: boolean; profile?: Profile },
): Promise<EnvironmentCheck> {
  const start = Date.now();
  const started = performance.now();
  let stage: Stage = "snapshot";
  let lockHash: string | null = null;
  let dependencies = 0;
  function receipt(stage: Stage): EnvironmentCheck {
    return {
      sha: options.sha,
      stage,
      image: nodeImage,
      lockHash,
      dependencies,
      downloads: options.downloads,
      at: start,
      ms: Math.round(performance.now() - started),
    };
  }
  const root = await fs.mkdtemp(path.join(tmpdir(), "scrapyard-check-"));
  try {
    const files = await read();
    const lock = files.get("package-lock.json");
    stage = "recipe";
    if (!lock || files.has("npm-shrinkwrap.json")) throw Error("Requires package-lock.json");
    lockHash = sha(lock);
    const manifest = JSON.parse(files.get("package.json")?.toString() ?? "");
    if (options.profile?.recipe === "test")
      z.object({ scripts: z.object({ test: z.string().min(1) }) }).parse(manifest);
    else packageFile.parse(manifest);
    const sources = archives(lock);
    dependencies = sources.size;
    stage = "snapshot";
    for (const [name, data] of files) {
      if (!safe(name)) continue;
      const target = path.join(root, "project", name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, data, { flag: "wx" });
    }
    stage = "cache";
    await fs.mkdir(path.join(root, "cache"));
    await prepare(options.cacheDir, root, options.downloads, sources);
    stage = "runtime";
    return receipt(await run(root, options.profile));
  } catch {
    // Return a stable failure category; private repository and npm output stay out of receipts.
    return receipt(stage);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
