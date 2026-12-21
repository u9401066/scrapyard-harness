// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { orcaRelease, readRenderer } from "../apps/chat-ui/src/lib/server/orca.ts";
import { type Release, versions } from "./version.mts";

const extensionId = "scrapyard.scrapyard-vscode-client";

export function verifyInstalled(list: string, expected: string) {
  const versions = list.split(/\r?\n/).filter((line) => line.startsWith(extensionId + "@"));
  if (versions.length !== 1 || versions[0] !== extensionId + "@" + expected)
    throw new Error("Expected exactly one installed " + extensionId + "@" + expected);
}

export function verifyPackage(
  info: {
    name?: string;
    publisher?: string;
    version?: string;
    scrapyardBuild?: { harness?: string; client?: string };
  },
  release: Release,
) {
  if (
    info.publisher + "." + info.name !== extensionId ||
    info.version !== release.vsix ||
    info.scrapyardBuild?.harness !== release.harness ||
    info.scrapyardBuild.client !== release.harness
  )
    throw new Error("VSIX identity or embedded Harness / Client version mismatch");
}

function digest(path: string) {
  if (!lstatSync(path).isFile()) throw new Error("Expected regular VSIX file");
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function verify() {
  const { values } = parseArgs({
    options: {
      ide: { type: "string" },
      runtime: { type: "string" },
      orca: { type: "string" },
      sha256: { type: "string" },
      "health-port": { type: "string" },
    },
  });
  const { changed, release } = versions();
  if (changed.size) throw new Error("Version drift in " + [...changed.keys()].join(", "));
  const name = "scrapyard-vscode-client-" + release.vsix + ".vsix";
  const vsix = resolve("packages/vscode-client/dist", name);
  const hash = digest(vsix);
  if (values.sha256 !== undefined && values.sha256 !== hash)
    throw new Error("Published VSIX digest mismatch");
  verifyPackage(
    JSON.parse(execFileSync("unzip", ["-p", vsix, "extension/package.json"], { encoding: "utf8" })),
    release,
  );
  console.log("Verified checkout and VSIX", release, hash);
  if (values.runtime !== undefined) {
    const dir = resolve(values.runtime);
    for (const [pkg, version] of [
      ["packages/server", release.harness],
      ["packages/client", release.harness],
      ["packages/protocol", release.harness],
      ["apps/chat-ui", release.web],
      ["packages/vscode-client", release.vsix],
    ] as const) {
      const path = join(dir, pkg, "package.json");
      if (!lstatSync(path).isFile() || JSON.parse(readFileSync(path, "utf8")).version !== version)
        throw new Error("Runtime version mismatch in " + pkg);
    }
    if (digest(join(dir, "apps/chat-ui/build/client/downloads", name)) !== hash)
      throw new Error("Web download differs from packaged VSIX");
    console.log("Verified runtime packages and Web download");
  }
  if (values.orca !== undefined) {
    readRenderer(values.orca);
    console.log("Verified external renderer and licenses", orcaRelease.tag);
  }
  const port = values["health-port"];
  if (port !== undefined) {
    if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
      throw new Error("Invalid loopback port");
    const response = await fetch("http://127.0.0.1:" + port + "/health", {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Harness health check failed");
    const h = (await response.json()) as { status?: string; harnessVersion?: string };
    if (h.status !== "ok" || h.harnessVersion !== release.harness)
      throw new Error("Running Harness version mismatch");
    console.log("Verified running Harness", h.harnessVersion);
  }
  if (values.ide !== undefined) {
    const ide = values.ide;
    if (ide !== "code" && ide !== "code-insiders")
      throw new Error("Specify --ide=code or --ide=code-insiders");
    verifyInstalled(
      execFileSync(ide, ["--list-extensions", "--show-versions"], {
        encoding: "utf8",
        timeout: 30000,
      }),
      release.vsix,
    );
    console.log("Verified installed extension", ide, release.vsix);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await verify();
