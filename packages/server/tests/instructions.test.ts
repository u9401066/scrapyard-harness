import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InstructionLoader } from "../src/instructions.js";
import { fixtureWorkspace } from "./helpers.js";

describe("InstructionLoader", () => {
  const cleanup: (() => Promise<void>)[] = [];

  afterEach(async () => {
    await Promise.all(cleanup.splice(0).map((callback) => callback()));
  });

  it("[instructions.boundary] omits instructions linked outside the worktree", async () => {
    const fixture = await fixtureWorkspace();
    cleanup.push(fixture.cleanup);
    const outside = path.join(fixture.root, "outside-instructions.md");
    await fs.writeFile(outside, "Outside the worktree");
    const dir = path.join(fixture.repoPath, "nested");
    await fs.mkdir(dir);
    await fs.symlink(outside, path.join(dir, "AGENTS.md"));
    await fs.writeFile(path.join(fixture.repoPath, "AGENTS.md"), "Root only");
    const loaded = new InstructionLoader().load(fixture.repoPath, "nested");
    expect(loaded.files).toEqual(["AGENTS.md"]);
    expect(loaded.content).not.toContain("Outside the worktree");
  });

  it("[instructions.scoped] loads AGENTS.md from repo root through the scoped operation path", async () => {
    const fixture = await fixtureWorkspace();
    cleanup.push(fixture.cleanup);
    await fs.writeFile(
      path.join(fixture.repoPath, "AGENTS.md"),
      "# Root instructions\n\nRun npm run precommit.\n",
    );
    await fs.mkdir(path.join(fixture.repoPath, "packages", "server"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(fixture.repoPath, "packages", "server", "AGENTS.md"),
      "# Server instructions\n\nPreserve event immutability.\n",
    );
    const loaded = new InstructionLoader().load(fixture.repoPath, "packages/server/src");
    expect(loaded.files).toEqual(["AGENTS.md", "packages/server/AGENTS.md"]);
    expect(loaded.content).toContain("Run npm run precommit");
    expect(loaded.content).toContain("Preserve event immutability");
  });
});
