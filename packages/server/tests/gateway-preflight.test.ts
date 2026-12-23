// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { once } from "node:events";
import { symlink } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import { HARNESS_VERSION } from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AcpAccess } from "../src/acp/access.js";
import { loadSettings } from "../src/config.js";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { resolveModelWindows } from "../src/model/capacity.js";
import { gatewayPreflight } from "../src/persistence/gateway-preflight.js";
import { FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

const marker = "fixture-private-value";
let f: Awaited<ReturnType<typeof fixtureWorkspace>>;
let app: ReturnType<typeof createApp>;
let model: ReturnType<typeof createServer>;
let env: NodeJS.ProcessEnv;
let received: string[];
let directory: string[];
let mainWindow: number;
let origin: string;

beforeEach(async () => {
  f = await fixtureWorkspace();
  received = [];
  mainWindow = 262144;
  directory = ["main", "route", "review"];
  model = createServer((request, response) => {
    request.resume();
    received.push(request.method + " " + request.url);
    response.end(
      JSON.stringify({
        data: directory.map((id) => ({
          id,
          owned_by: marker,
          meta: { n_ctx: id === "main" ? mainWindow : 131072 },
        })),
      }),
    );
  });
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  const address = model.address();
  if (!address || typeof address === "string") throw Error("No test listener");
  app = createApp(f.settings, new FakePlanningModel(), new FakeAgentModel());
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
  env = {
    SCRAPYARD_PORT: new URL(origin).port,
    SCRAPYARD_DATA_DIR: f.settings.dataDir,
    SCRAPYARD_REPOSITORY_ROOT: f.settings.repositoryRoot,
    SCRAPYARD_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
    SCRAPYARD_MODEL_NAME: "main",
    SCRAPYARD_MODEL_API_KEY: marker,
    SCRAPYARD_API_TOKEN: marker,
    SCRAPYARD_CONTINUOUS_ENABLED: "false",
    SCRAPYARD_MODEL_ROUTES_JSON: JSON.stringify({
      coder: { model: "route", harnessProfile: { reviewModel: "review" } },
    }),
  };
});
afterEach(async () => {
  model.closeAllConnections();
  model.close();
  await app.close();
  await f.cleanup();
});

const run = (values: NodeJS.ProcessEnv = {}) =>
  gatewayPreflight(HARNESS_VERSION, { ...env, ...values });
const health = async () =>
  (await fetch(origin + "/healthz", { headers: { connection: "close" } })).json();
function snapshot() {
  const db = app.services.store.database;
  return db
    .prepare(`SELECT
    (SELECT count(*) FROM web_devices) AS paired,
    (SELECT count(*) FROM web_pairing WHERE approved=0) AS pending,
    (SELECT count(*) FROM acp_devices WHERE token_hash IS NULL) AS acp,
    (SELECT count(*) FROM sessions WHERE status='WAITING_APPROVAL') AS plans
  `)
    .get();
}
it("[gateway.preflight] replays retired aliases before switching and preserves live grants, approval counts and service availability", async () => {
  const db = app.services.store.database;
  const web = new WebAccess(db);
  const token = web.issueDevice().token;
  const pending = web.start();
  new AcpAccess(db).start();
  const session = await app.services.engine.createSession("demo");
  await app.services.engine.generatePlan(session.id, "synthetic");
  const before = snapshot();
  expect(before).toEqual({ paired: 1, pending: 1, acp: 1, plans: 1 });
  const changes = db.prepare("PRAGMA data_version").get();
  for (const invalid of [
    { SCRAPYARD_MODEL_NAME: " AGENT " },
    { SCRAPYARD_MODEL_ROUTES_JSON: JSON.stringify({ coder: { model: "agent" } }) },
    { SCRAPYARD_MODEL_ROUTES_JSON: marker },
    { SCRAPYARD_MODEL_BASE_URL: "https://outside.invalid/v1" },
  ]) {
    expect(await run(invalid)).toEqual({ ok: false, code: "configuration" });
    expect(await health()).toEqual({ status: "alive" });
  }
  expect(received).toHaveLength(0);
  expect(await run()).toEqual({ ok: true, code: "ready" });
  expect(received).toEqual(Array(3).fill("GET /v1/models"));
  const settings = loadSettings(env);
  mainWindow = 32768;
  expect((await resolveModelWindows(settings)).capacity.map((item) => item.windowTokens)).toEqual([
    32768, 131072,
  ]);
  mainWindow = 262144;
  expect((await resolveModelWindows(settings)).capacity.map((item) => item.windowTokens)).toEqual([
    262144, 131072,
  ]);
  expect(settings.contextBudget?.contextWindow).toBeUndefined();
  expect(snapshot()).toEqual(before);
  expect(db.prepare("PRAGMA data_version").get()).toEqual(changes);
  expect(web.isDeviceToken(token)).toBe(true);
  expect(web.redeem(pending.proof)).toEqual({ state: "pending" });
  await app.close();
  app = createApp(loadSettings(env), new FakePlanningModel(), new FakeAgentModel());
  origin = await app.listen({ host: "127.0.0.1", port: Number(env.SCRAPYARD_PORT) });
  expect(await health()).toEqual({ status: "alive" });
  expect(snapshot()).toEqual(before);
  expect(new WebAccess(app.services.store.database).isDeviceToken(token)).toBe(true);
});
it("[gateway.preflightdeny] fails closed on wrong versions, state, paths and every unavailable role including reviewers", async () => {
  expect(await gatewayPreflight("0.0.0", env)).toEqual({ ok: false, code: "version" });
  expect(await run({ SCRAPYARD_PORT: "1" })).toEqual({ ok: false, code: "incumbent" });
  const link = join(f.root, "alternate");
  await symlink(f.settings.dataDir, link, "dir");
  expect(await run({ SCRAPYARD_DATA_DIR: link })).toEqual({ ok: false, code: "directory" });
  expect(await run({ SCRAPYARD_HOST: "0.0.0.0", SCRAPYARD_API_TOKEN: "" })).toEqual({
    ok: false,
    code: "authorization",
  });
  expect(received).toHaveLength(0);
  const normal = directory;
  for (const id of normal) {
    directory = normal.filter((entry) => entry !== id);
    expect(await run()).toEqual({ ok: false, code: "catalog" });
  }
  directory = [...normal, "agent"];
  expect(await run()).toEqual({ ok: false, code: "catalog" });
  expect(received.every((row) => row === "GET /v1/models")).toBe(true);
  const db = app.services.store.database;
  db.prepare("INSERT INTO web_devices VALUES (?, ?)").run("invalid", Date.now());
  expect(await run()).toEqual({ ok: false, code: "authorization" });
  db.prepare("INSERT INTO schema_migrations VALUES (?, ?)").run(99999, Date.now());
  expect(await run()).toEqual({ ok: false, code: "schema" });
  await app.gateway.drain();
  expect(await run()).toEqual({ ok: false, code: "incumbent" });
  expect(await health()).toEqual({ status: "alive" });
});
it("[gateway.preflightcli] returns only category codes and exits nonzero without touching a running service on errors", async () => {
  const cli = (settings: NodeJS.ProcessEnv) =>
    promisify(execFile)(
      process.execPath,
      [
        "--import",
        "tsx",
        "packages/server/src/cli.ts",
        "gateway",
        "preflight",
        "--version",
        HARNESS_VERSION,
      ],
      { env: { ...settings, NODE_NO_WARNINGS: "1" }, timeout: 12000 },
    );
  await expect(cli({ ...env, SCRAPYARD_MODEL_NAME: "agent" })).rejects.toMatchObject({
    code: 1,
    stdout: '{"ok":false,"code":"configuration"}\n',
    stderr: "",
  });
  const result = await cli(env);
  expect(result.stdout).toBe('{"ok":true,"code":"ready"}\n');
  expect(result.stderr).toBe("");
  expect(await health()).toEqual({ status: "alive" });
});
