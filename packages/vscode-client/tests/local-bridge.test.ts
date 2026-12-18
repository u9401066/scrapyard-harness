// SPDX-License-Identifier: Apache-2.0
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { localSnapshot } from "../src/local-bridge.js";

it("[work.local] snapshots only bounded workspace text without following links", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scrapyard-local-"));
  try {
    await mkdir(path.join(root, "src"));
    await writeFile(path.join(root, "src/x.ts"), "本機");
    expect(await localSnapshot(root, "src/x.ts")).toBe("本機");
    await symlink("src", path.join(root, "alias"));
    await symlink("src/x.ts", path.join(root, "y"));
    await writeFile(path.join(root, "binary"), Buffer.alloc(10));
    await writeFile(path.join(root, "large"), " ".repeat(524289));
    await link(path.join(root, "src/x.ts"), path.join(root, "hard"));
    for (const file of [
      "../x",
      ".env",
      ".git/config",
      "src/../y",
      "alias/x.ts",
      "y",
      "binary",
      "large",
      "hard",
      "src",
    ])
      await expect(localSnapshot(root, file)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
