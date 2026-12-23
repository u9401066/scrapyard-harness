// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Command } from "commander";
import { loadSettings } from "../config.js";
import { localFetch } from "../local-network.js";
import { resolveModelWindows } from "../model/capacity.js";
import { gatewayPreflight } from "./gateway-preflight.js";
import { runSoak } from "./gateway-soak.js";

const exec = promisify(execFile);
const unit = "scrapyard-harness-local.service";
const systemctl = (...args: string[]) =>
  exec("/usr/bin/systemctl", ["--user", ...args], { timeout: 150_000 });
const server = fileURLToPath(new URL("../server.js", import.meta.url));

export const supervision = `[Unit]
StartLimitIntervalSec=180
StartLimitBurst=5

[Service]
Restart=on-failure
RestartSec=3s
TimeoutStopSec=120s
NotifyAccess=all
WatchdogSec=90s
WatchdogSignal=SIGKILL
`;

function safePath(value: string) {
  if (!path.isAbsolute(value) || /[\p{Cc}%"'`$\\]/u.test(value)) throw Error("Unsafe service path");
  return path.normalize(value);
}
function parsePort(text: string) {
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid port");
  return port;
}

export function gatewayUnit(root: string, data: string, port: number, entry = server) {
  const working = path.resolve(safePath(entry), "../../../..");
  return `[Unit]
Description=Scrapyard Harness local gateway
After=network.target

[Service]
Type=exec
UMask=0077
NoNewPrivileges=yes
WorkingDirectory=${working}
EnvironmentFile=-%h/.config/scrapyard/gateway.conf
ExecStart=/usr/bin/env "SCRAPYARD_HOST=127.0.0.1" "SCRAPYARD_PORT=${parsePort(String(port))}" "SCRAPYARD_REPOSITORY_ROOT=${safePath(root)}" "SCRAPYARD_DATA_DIR=${safePath(data)}" "${safePath(process.execPath)}" "${entry}"
${supervision}
[Install]
WantedBy=default.target
`;
}

async function install(options: { root: string; data: string; port: string }) {
  const state = await systemctl("show", unit, "--property=LoadState", "--value");
  if (state.stdout.trim() !== "not-found")
    throw Error("Existing gateway is managed separately. Use gateway doctor.");
  const file = path.join(homedir(), ".config/systemd/user", unit);
  const root = path.resolve(options.root),
    data = path.resolve(options.data);
  const contents = gatewayUnit(root, data, parsePort(options.port));
  if (!(await fs.stat(server)).isFile()) throw Error("Build the server before installing");
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  if ((await fs.realpath(path.dirname(file))) !== path.dirname(file))
    throw Error("Unsafe service directory");
  await fs.mkdir(data, { recursive: true, mode: 0o700 });
  if (
    !(await fs.stat(root)).isDirectory() ||
    (await fs.realpath(root)) !== root ||
    (await fs.realpath(data)) !== data
  )
    throw Error("Choose real repository and data directories");
  await fs.writeFile(file, contents, { flag: "wx", mode: 0o600 });
  await systemctl("daemon-reload");
  await systemctl("enable", "--now", unit);
}

export function serviceSummary(text: string) {
  const props = new Map(
    text
      .trim()
      .split("\n")
      .map((line) => [line.split("=")[0], line.split("=")[1]]),
  );
  const count = Number(props.get("NRestarts"));
  const memory = Number(props.get("MemoryCurrent"));
  return {
    installed: props.get("LoadState") === "loaded",
    active: props.get("ActiveState") === "active" && props.get("SubState") === "running",
    enabled: props.get("UnitFileState") === "enabled",
    restart: ["always", "on-failure"].includes(props.get("Restart") ?? ""),
    watchdog:
      !!props.get("WatchdogUSec") && !["0", "infinity"].includes(props.get("WatchdogUSec") ?? ""),
    restarts: Number.isSafeInteger(count) && count >= 0 ? count : null,
    memoryBytes: Number.isSafeInteger(memory) && memory >= 0 ? memory : null,
  };
}
async function serviceState() {
  const result = await systemctl(
    "show",
    unit,
    "--property=LoadState,ActiveState,SubState,UnitFileState,Restart,WatchdogUSec,NRestarts,MemoryCurrent",
  );
  return serviceSummary(result.stdout);
}

export async function inspectGateway(port: number) {
  const origin = `http://127.0.0.1:${parsePort(String(port))}`;
  const probe = async (route: string) => {
    try {
      const response = await localFetch(
        origin + route,
        { signal: AbortSignal.timeout(4000) },
        origin,
      );
      return (await response.json()) as { status?: string; checks?: Record<string, unknown> };
    } catch {
      return null;
    }
  };
  const [service, live, started, ready, linger] = await Promise.all([
    serviceState(),
    probe("/healthz"),
    probe("/startupz"),
    probe("/readyz"),
    exec(
      "/usr/bin/loginctl",
      ["show-user", String(userInfo().uid), "--property=Linger", "--value"],
      { timeout: 3000 },
    ).then(
      (x) => x.stdout.trim() === "yes",
      () => false,
    ),
  ]);
  const checks = ready?.checks;
  return {
    ...service,
    linger,
    live: live?.status === "alive",
    started: started?.status === "started",
    ready: ready?.status === "ready",
    database: checks?.database === true,
    scheduler: checks?.scheduler === true,
    model: checks?.model === true,
    continuous: checks?.continuous === true,
    draining: checks?.draining === true,
  };
}

export function registerGateway(program: Command) {
  const gateway = program.command("gateway").description("Manage the local Linux user service");
  gateway
    .command("preflight")
    .description("Check the candidate against the running gateway without switching services")
    .requiredOption("--version <version>", "expected candidate version without the tag prefix")
    .action(async (options: { version: string }) => {
      const report = await gatewayPreflight(options.version);
      console.log(JSON.stringify(report));
      if (!report.ok) process.exitCode = 1;
    });
  gateway
    .command("capacity")
    .description("Inspect configured inference windows without sending a prompt")
    .action(async () => {
      try {
        const { capacity } = await resolveModelWindows(loadSettings());
        console.log(JSON.stringify(capacity, null, 2));
        if (capacity.some((c) => c.source === "unavailable")) process.exitCode = 1;
      } catch {
        console.error("Invalid model or context budget configuration");
        process.exitCode = 1;
      }
    });
  gateway
    .command("install")
    .requiredOption("--root <path>", "existing repository registry root")
    .option(
      "--data <path>",
      "private data directory",
      path.join(homedir(), ".local/share/scrapyard-harness/data"),
    )
    .option("--port <port>", "loopback port", "8080")
    .action(install);
  for (const verb of ["start", "stop", "restart"]) {
    gateway.command(verb).action(async () => {
      await systemctl(verb, unit);
    });
  }
  gateway.command("status").action(async () => {
    const status = await serviceState();
    console.log(JSON.stringify(status, null, 2));
    if (!status.active) process.exitCode = 1;
  });
  gateway
    .command("doctor")
    .option("--port <port>", "loopback port", "8080")
    .action(async (options) => {
      const report = await inspectGateway(parsePort(options.port));
      console.log(JSON.stringify(report, null, 2));
      if (
        !report.active ||
        !report.enabled ||
        !report.linger ||
        !report.restart ||
        !report.watchdog ||
        !report.live ||
        !report.started ||
        !report.ready ||
        !report.continuous
      )
        process.exitCode = 1;
    });
  gateway
    .command("soak")
    .option("--port <port>", "loopback port", "8080")
    .option("--hours <hours>", "24 to 72", "72")
    .requiredOption("--output <directory>", "private observation directory")
    .action(async (options) => {
      const port = parsePort(options.port);
      await runSoak(path.resolve(options.output), port, Number(options.hours), () =>
        inspectGateway(port),
      );
    });
}
