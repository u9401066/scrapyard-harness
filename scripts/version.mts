// SPDX-License-Identifier: Apache-2.0
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const core = ["client", "kernel", "plugins", "protocol", "server"].map(
  (name) => "packages/" + name,
);
const workspaces = ["", ...core, "apps/chat-ui", "packages/vscode-client"];
function read(path: string) {
  if (!lstatSync(path).isFile()) throw new Error("Expected a regular file: " + path);
  return readFileSync(path, "utf8");
}
type Manifest = { name: string; version: string; dependencies?: Record<string, string> };

export function nextVersion(current: string, bump: string) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(current))
    throw new Error("Expected a stable major.minor.patch version");
  const [major, minor, patch] = current.split(".");
  if (bump === "minor") return [major, Number(minor) + 1, 0].join(".");
  if (bump === "patch") return [major, minor, Number(patch) + 1].join(".");
  throw new Error("Specify minor or patch and a release summary");
}

// Only release metadata changes here. Plugin, Web and VSIX package versions
// have independent lifecycles and dependencies are never re-resolved.
export function versions(target?: string) {
  const version: string = JSON.parse(read("package.json")).version;
  const next = target ?? version;
  const changed = new Map<string, string>();
  const update = (path: string, value: string) => {
    if (read(path) !== value) changed.set(path, value);
  };
  const lock = JSON.parse(read("package-lock.json"));
  lock.version = next;
  for (const dir of workspaces) {
    const path = dir ? dir + "/package.json" : "package.json";
    const data: Manifest = JSON.parse(read(path));
    const entry = lock.packages[dir];
    if (!entry || entry.name !== data.name) throw new Error("Invalid lockfile entry for " + path);
    if (!dir || core.includes(dir)) data.version = entry.version = next;
    for (const name of Object.keys(data.dependencies ?? {})) {
      if (
        !name.startsWith("@scrapyard/") ||
        !core.includes(name.replace("@scrapyard/", "packages/"))
      )
        continue;
      if (!data.dependencies || !entry.dependencies?.[name])
        throw new Error("Missing workspace dependency in " + path);
      data.dependencies[name] = entry.dependencies[name] = next;
    }
    update(path, JSON.stringify(data, null, dir === "apps/chat-ui" ? "\t" : 2) + "\n");
  }
  update("package-lock.json", JSON.stringify(lock, null, 2) + "\n");
  const source = "packages/protocol/src/index.ts";
  const pattern = /export const HARNESS_VERSION = "[\d.]+" as const;/;
  if (!pattern.test(read(source))) throw new Error("Missing protocol version");
  update(
    source,
    read(source).replace(pattern, `export const HARNESS_VERSION = "${next}" as const;`),
  );
  for (const path of ["scrapyard.manifest.yaml", "manifests/scrapyard.manifest.yaml"]) {
    if (!/^version: "[\d.]+"/.test(read(path))) throw new Error("Missing version in " + path);
    update(path, read(path).replace(/^version: "[\d.]+"/, `version: "${next}"`));
  }
  return { version, changed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version, changed } = versions();
  if (changed.size) throw new Error("Version drift in " + [...changed.keys()].join(", "));
  if (process.argv[2] === "--prepare") {
    const next = nextVersion(version, process.argv[3] ?? "");
    const notes = "releases/v" + next + ".md";
    const summary = process.argv.slice(4).join(" ").trim();
    if (!summary || existsSync(notes)) throw new Error("Provide a summary for a new release");
    const patch = versions(next);
    mkdirSync("releases", { recursive: true });
    if (!lstatSync("releases").isDirectory()) throw new Error("Expected a releases directory");
    writeFileSync(notes, "# Scrapyard Harness v" + next + "\n\n" + summary + "\n", { flag: "wx" });
    for (const [path, text] of patch.changed) writeFileSync(path, text);
    console.log("Prepared", next, "for review. Stage the version files and", notes);
  } else console.log("Harness version", version, "is consistent");
}
