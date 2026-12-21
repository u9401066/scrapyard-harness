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

export type Release = { harness: string; web: string; vsix: string };

export const releaseDocs = [
  "README.md",
  "apps/chat-ui/README.md",
  "packages/vscode-client/README.md",
  ".scrapyard/memory/activeContext.md",
  "memory-bank/activeContext.md",
];

// The VSIX is packaged in isolation, with no parent checkout for documentation links.
export function checkVsixReadme(text: string) {
  if (/\]\(\s*<?\.\.\//.test(text))
    throw new Error("Use a published URL for links outside the VSIX");
}

export function checkReleaseStaging(files: ReadonlySet<string>, version: string) {
  for (const path of [
    ...releaseDocs,
    ...workspaces.map((dir) => (dir ? dir + "/package.json" : "package.json")),
    "package-lock.json",
    "packages/protocol/src/index.ts",
    "scrapyard.manifest.yaml",
    "manifests/scrapyard.manifest.yaml",
    "releases/v" + version + ".md",
  ]) {
    if (!files.has(path)) throw new Error("Missing staged release file: " + path);
  }
}

export function releaseLine({ harness, web, vsix }: Release) {
  const url = "https://github.com/u9401066/scrapyard-harness/releases";
  return (
    "[Harness Server / Client v" +
    harness +
    "](" +
    url +
    "/tag/v" +
    harness +
    ") · Web v" +
    web +
    " · [VSIX v" +
    vsix +
    "](" +
    url +
    "/download/v" +
    harness +
    "/scrapyard-vscode-client-" +
    vsix +
    ".vsix)"
  );
}

export function syncReleaseDoc(text: string, release: Release) {
  const start = "<!-- scrapyard:release -->";
  const end = "<!-- /scrapyard:release -->";
  const first = text.indexOf(start);
  const last = text.indexOf(end);
  if (
    first < 0 ||
    last < first ||
    first !== text.lastIndexOf(start) ||
    last !== text.lastIndexOf(end)
  )
    throw new Error("Expected one release block");
  return (
    text.slice(0, first + start.length) + "\n\n" + releaseLine(release) + "\n\n" + text.slice(last)
  );
}

// Both UI bundles embed the shared client. A new release needs fresh artifact
// versions even when only their bundled dependencies changed.
export function versions(target?: string) {
  const version: string = JSON.parse(read("package.json")).version;
  const next = target ?? version;
  const bump =
    next === version ? undefined : next === nextVersion(version, "patch") ? "patch" : "minor";
  if (bump && next !== nextVersion(version, bump))
    throw new Error("Expected the next stable release");
  const component = (dir: string) => {
    const current: string = JSON.parse(read(dir + "/package.json")).version;
    const updated = nextVersion(current, bump ?? "patch");
    return bump ? updated : current;
  };
  const release = {
    harness: next,
    web: component("apps/chat-ui"),
    vsix: component("packages/vscode-client"),
  };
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
    data.version = entry.version =
      dir === "apps/chat-ui" ? release.web : dir === "packages/vscode-client" ? release.vsix : next;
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
  for (const path of releaseDocs) {
    const text = read(path);
    if (path === "packages/vscode-client/README.md") checkVsixReadme(text);
    update(path, syncReleaseDoc(text, release));
  }
  return { version, release, changed };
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
    writeFileSync(
      notes,
      "# Scrapyard Harness v" +
        next +
        "\n\n" +
        releaseLine(patch.release) +
        "\n\n" +
        summary +
        "\n",
      { flag: "wx" },
    );
    for (const [path, text] of patch.changed) writeFileSync(path, text);
    console.log("Prepared", next, "for review. Stage the version files and", notes);
  } else console.log("Harness version", version, "is consistent");
}
