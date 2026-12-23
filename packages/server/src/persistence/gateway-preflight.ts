// SPDX-License-Identifier: Apache-2.0
import { constants, lstatSync } from "node:fs";
import { access, lstat, readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HARNESS_VERSION } from "@scrapyard/protocol";
import { z } from "zod";
import { loadSettings } from "../config.js";
import { localFetch } from "../local-network.js";
import { resolveModelWindows } from "../model/capacity.js";
import { assertModelCatalog } from "../model/inference-catalog.js";
import { parseRoutes, routeConnection } from "../model/router.js";
import { SCHEMA_VERSION } from "../store/schema.js";

const version = z.string().regex(/^\d+\.\d+\.\d+$/);
const current = z.object({
  status: z.literal("ok"),
  database: z.string(),
  harnessVersion: version,
  continuousRunner: z.boolean(),
});

async function existingDirectory(path: string, writable: boolean) {
  if (!(await lstat(path)).isDirectory() || (await realpath(path)) !== path) return false;
  await access(path, constants.R_OK | constants.X_OK | (writable ? constants.W_OK : 0));
  return true;
}

async function existingDatabase(file: string) {
  if (!(await lstat(file)).isFile() || (await realpath(file)) !== file) return false;
  await access(file, constants.R_OK | constants.W_OK);
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const sidecar = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (sidecar && !sidecar.isFile()) return false;
  }
  return true;
}

// Do not construct EventStore or WebAccess. Their setup and grants can write,
// migrate or delete expired rows. Only aggregate predicates leave SQLite.
function inspectState(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN");
    const schema = db.prepare("SELECT max(version) AS version FROM schema_migrations").get();
    if (schema?.version !== SCHEMA_VERSION) return "schema" as const;
    const invalid = db
      .prepare(`
      SELECT
        EXISTS(SELECT 1 FROM web_devices WHERE length(token_hash)<>64 OR expires_at<=0) OR
        EXISTS(SELECT 1 FROM web_pairing WHERE length(proof_hash)<>64 OR approved NOT IN (0,1) OR expires<=0) OR
        EXISTS(SELECT 1 FROM acp_devices WHERE approved NOT IN (0,1) OR expires_at<=0
          OR (proof_hash IS NULL) = (token_hash IS NULL)
          OR length(coalesce(proof_hash, token_hash))<>64 OR (token_hash IS NOT NULL AND approved<>1))
        AS invalid
    `)
      .get();
    db.prepare("SELECT count(*) FROM sessions WHERE status='WAITING_APPROVAL'").get();
    return invalid?.invalid === 0 ? null : ("authorization" as const);
  } finally {
    db.close();
  }
}

type Failure =
  "version" | "configuration" | "directory" | "incumbent" | "schema" | "authorization" | "catalog";
const blocked = (code: Failure) => ({ ok: false, code }) as const;

// Run under the same service environment, user and working directory as the
// candidate. Never read or shell-parse service files. Never perform a cutover.
export async function gatewayPreflight(
  expectedVersion: string,
  environment: NodeJS.ProcessEnv = process.env,
) {
  let stage: Failure = "version";
  try {
    const manifest = JSON.parse(
      await readFile(new URL("../../package.json", import.meta.url), "utf8"),
    );
    const entry = new URL(
      import.meta.url.endsWith(".ts") ? "../server.ts" : "../server.js",
      import.meta.url,
    );
    if (
      !(await lstat(entry)).isFile() ||
      expectedVersion !== HARNESS_VERSION ||
      manifest.version !== HARNESS_VERSION ||
      manifest.dependencies?.["@scrapyard/protocol"] !== HARNESS_VERSION
    )
      return blocked(stage);

    stage = "configuration";
    const settings = loadSettings(environment);
    const routes = parseRoutes(settings.modelRoutesJson);
    if (!settings.apiToken && !["127.0.0.1", "localhost", "::1"].includes(settings.host))
      return blocked("authorization");

    stage = "directory";
    if (
      !(await existingDirectory(settings.repositoryRoot, false)) ||
      !(await existingDirectory(settings.dataDir, true)) ||
      !(await existingDatabase(settings.databasePath))
    )
      return blocked(stage);
    for (const directory of settings.pluginPaths) {
      if (!(await existingDirectory(resolve(directory), false))) return blocked(stage);
    }

    stage = "incumbent";
    const origin = `http://${settings.host === "::1" ? "[::1]" : "127.0.0.1"}:${settings.port}`;
    const response = await localFetch(
      origin + "/health",
      { signal: AbortSignal.timeout(3000) },
      origin,
    );
    if (!response.ok) {
      await response.body?.cancel();
      return blocked(stage);
    }
    const running = current.parse(await response.json());
    if (running.database !== settings.databasePath) return blocked(stage);
    const startup = await localFetch(
      origin + "/startupz",
      { signal: AbortSignal.timeout(3000) },
      origin,
    );
    if (!startup.ok) {
      await startup.body?.cancel();
      return blocked(stage);
    }
    z.object({ status: z.literal("started") }).parse(await startup.json());

    stage = "authorization";
    const state = inspectState(settings.databasePath);
    if (state) return blocked(state);

    stage = "catalog";
    const { capacity } = await resolveModelWindows(settings);
    if (capacity.some((row) => row.source === "unavailable")) return blocked(stage);
    // Summarization may use a separate model on the same route.
    const signal = AbortSignal.timeout(3000);
    await Promise.all(
      Object.values(routes).map(async (target) => {
        const model = target.harnessProfile?.reviewModel;
        if (!model || model === target.model) return;
        const { baseUrl, apiKey } = routeConnection(settings, target);
        const list = await localFetch(baseUrl.replace(/\/$/, "") + "/models", {
          signal,
          headers: apiKey ? { authorization: "Bearer " + apiKey } : {},
        });
        await assertModelCatalog(list, model);
      }),
    );
    return { ok: true, code: "ready" } as const;
  } catch {
    // CLI callers must never log exception messages or nested provider values.
    return blocked(stage);
  }
}
