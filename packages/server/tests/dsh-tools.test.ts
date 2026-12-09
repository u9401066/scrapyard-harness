import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServices } from "../src/services.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

describe("DSH core tools", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
    await fs.writeFile(path.join(fixture.repoPath, ".env"), "SECRET=do-not-expose\n");
    await fs.writeFile(path.join(fixture.root, "outside.txt"), "outside secret\n");
    await fs.symlink(path.join(fixture.root, "outside.txt"), path.join(fixture.repoPath, "link"));
    await fs.mkdir(path.join(fixture.repoPath, ".agents", "skills", "project-check"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(fixture.repoPath, ".agents", "skills", "project-check", "SKILL.md"),
      "---\nname: project-check\ndescription: Run the project-specific verification checklist.\n---\nRead this repository AGENTS.md first, then run the narrow test.\n",
    );
    await execa("git", ["add", "-f", ".env", "link", ".agents"], {
      cwd: fixture.repoPath,
    });
    await execa("git", ["commit", "-m", "sensitive fixture"], {
      cwd: fixture.repoPath,
    });
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("never exposes sensitive tracked files through read or search tools", async () => {
    const services = createServices(fixture.settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    const runId = services.store.createAgentRun({
      sessionId: session.id,
      role: "explorer",
      modelId: "dsh-test",
      worktreePath: session.worktreePath,
    });
    const scoped = services.pluginBus.scoped({
      sessionId: session.id,
      agentRunId: runId,
      role: "explorer",
      groups: ["filesystem", "search"],
    });
    const turn = {
      sessionId: session.id,
      agentRunId: runId,
      objective: "read code",
      systemPrompt: "test",
      observations: [],
      artifacts: {},
    };
    await expect(
      scoped.execute(
        {
          id: randomUUID(),
          name: "filesystem.read_file",
          group: "filesystem",
          arguments: { path: ".env" },
        },
        turn,
      ),
    ).rejects.toThrow(/sensitive path/);
    await expect(
      scoped.execute(
        {
          id: randomUUID(),
          name: "filesystem.read_file",
          group: "filesystem",
          arguments: { path: "link" },
        },
        turn,
      ),
    ).rejects.toThrow(/escapes the worktree/);
    await expect(
      scoped.execute(
        {
          id: randomUUID(),
          name: "search.literal",
          group: "search",
          arguments: { query: "do-not-expose" },
        },
        turn,
      ),
    ).resolves.toEqual([]);
    const skill = await scoped.execute(
      {
        id: randomUUID(),
        name: "skills.activate",
        group: "search",
        arguments: { name: "project-check" },
      },
      turn,
    );
    expect(skill).toMatchObject({
      name: "project-check",
      source: "project",
      instructions: expect.stringContaining("AGENTS.md"),
    });
    expect(
      services.agentPlugins.diagnostics().filter((diagnostic) => diagnostic.severity === "error"),
    ).toEqual([]);
    expect(services.prompts.list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "code-localization" }),
        expect.objectContaining({ name: "terminal-safety" }),
      ]),
    );
    services.store.close();
  });
});
