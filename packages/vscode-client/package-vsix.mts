import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createVSIX } from "@vscode/vsce";
import manifest from "./package.json" with { type: "json" };

// VS Code uses an unscoped extension ID. The workspace and its dependencies
// keep their npm names, and esbuild includes the runtime dependencies in main.
const { scripts, dependencies, devDependencies, ...metadata } = manifest;
const extension = {
  ...metadata,
  name: "scrapyard-vscode-client",
  scrapyardBuild: {
    harness: dependencies["@scrapyard/protocol"],
    client: dependencies["@scrapyard/client"],
  },
};
const workspace = import.meta.dirname;
const staging = await mkdtemp(path.join(tmpdir(), "scrapyard-vsix-"));
const output = path.join(workspace, "dist", `${extension.name}-${extension.version}.vsix`);
try {
  await mkdir(path.join(staging, "dist"));
  await copyFile(path.join(workspace, extension.main), path.join(staging, extension.main));
  await copyFile(
    path.join(workspace, "dist/chat-webview.js"),
    path.join(staging, "dist/chat-webview.js"),
  );
  await copyFile(
    path.join(workspace, "dist/chat-webview.css"),
    path.join(staging, "dist/chat-webview.css"),
  );
  await mkdir(path.join(staging, "media"));
  await copyFile(path.join(workspace, "media/chat.svg"), path.join(staging, "media/chat.svg"));
  for (const file of ["LICENSE", "NOTICE"]) {
    await copyFile(path.resolve(workspace, "../..", file), path.join(staging, file));
  }
  for (const name of ["ws", "zod"]) {
    const license = new URL("./LICENSE", import.meta.resolve(`${name}/package.json`));
    await copyFile(license, path.join(staging, `LICENSE-${name}.txt`));
  }
  await copyFile(path.join(workspace, ".vscodeignore"), path.join(staging, ".vscodeignore"));
  await copyFile(path.join(workspace, "README.md"), path.join(staging, "README.md"));
  await writeFile(path.join(staging, "package.json"), JSON.stringify(extension, null, 2));
  await createVSIX({
    cwd: staging,
    packagePath: output,
    dependencies: false,
    allowMissingRepository: true,
  });
} finally {
  await rm(staging, { recursive: true, force: true });
}
