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

  it("[instructions.alias] repeats the scope in order without repeating an aliased body", async () => {
    const fixture = await fixtureWorkspace();
    cleanup.push(fixture.cleanup);
    const root = fixture.repoPath;
    const source = path.join(root, "AGENTS.md");
    const nested = path.join(root, "pkg", "src");
    await fs.mkdir(path.join(nested, "sub"), { recursive: true });
    const original = "Preserve intentional repetition.\n".repeat(10);
    await fs.writeFile(source, original);
    await fs.writeFile(path.join(root, "pkg", "AGENTS.md"), "Local override");
    await fs.symlink(source, path.join(nested, "AGENTS.md"));
    await fs.link(source, path.join(nested, "sub", "AGENTS.md"));
    const loader = new InstructionLoader();
    const loaded = loader.load(root, "pkg/src/sub");
    expect(loaded.content.split(original)).toHaveLength(2);
    expect(loaded.content).toMatch(
      /Local override[\s\S]*pkg\/src\/AGENTS\.md[\s\S]*pkg\/src\/sub\/AGENTS\.md/,
    );
    expect(loaded.content.match(/Reapply instructions from section 1/g)).toHaveLength(2);
    expect(loaded.content).not.toContain(root);
    expect(loader.load(root, "pkg/src/sub")).toEqual(loaded);
    await fs.writeFile(source, "Updated rule");
    expect(loader.load(root, "pkg/src/sub").content.split("Updated rule")).toHaveLength(2);
  });

  it("[instructions.distinct] preserves independent scopes and literal text without expanding other files", async () => {
    const fixture = await fixtureWorkspace();
    cleanup.push(fixture.cleanup);
    const root = fixture.repoPath;
    const nested = path.join(root, "pkg");
    const rule = "Repeat here.\nRepeat here.\n@CLAUDE.md";
    await fs.mkdir(nested);
    await fs.writeFile(path.join(root, "AGENTS.md"), rule);
    await fs.writeFile(path.join(nested, "AGENTS.md"), rule);
    await fs.writeFile(path.join(root, "CLAUDE.md"), "Not a project instruction source.");
    const loaded = new InstructionLoader().load(root, "pkg");
    expect(loaded.files).toEqual(["AGENTS.md", "pkg/AGENTS.md"]);
    expect(loaded.content.split(rule)).toHaveLength(3);
    expect(loaded.content).not.toContain("Not a project instruction source.");
  });

  it("[instructions.protected] excludes protected targets before indexing and rejects traversal", async () => {
    const fixture = await fixtureWorkspace();
    cleanup.push(fixture.cleanup);
    const root = fixture.repoPath;
    const hidden = path.join(root, ".aws");
    const nested = path.join(root, "pkg");
    await fs.mkdir(hidden);
    await fs.mkdir(nested);
    const source = path.join(hidden, "AGENTS.md");
    await fs.writeFile(source, "Synthetic protected path");
    await fs.symlink(source, path.join(root, "AGENTS.md"));
    await fs.writeFile(path.join(nested, "AGENTS.md"), "Local only");
    const loader = new InstructionLoader();
    expect(loader.load(root, ".aws").files).toEqual([]);
    expect(loader.load(root, "../pkg").files).toEqual([]);
    expect(loader.load(root, "pkg").files).toEqual(["pkg/AGENTS.md"]);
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
