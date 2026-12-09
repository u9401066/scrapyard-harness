import { randomUUID } from "node:crypto";
import type { KernelTurn } from "@scrapyard/kernel";
import { describe, expect, it } from "vitest";
import { PluginBus } from "../src/index.js";

describe("PluginBus", () => {
  it("enforces role and tool-group scope at invocation time", async () => {
    const bus = new PluginBus();
    bus.register({
      name: "core",
      version: "0.3.0",
      tools: [
        {
          name: "git.diff",
          group: "git",
          description: "Return a deterministic diff",
          readOnly: true,
          roles: ["explorer", "verifier"],
          execute: async () => "diff",
        },
      ],
    });
    const turn: KernelTurn = {
      sessionId: randomUUID(),
      agentRunId: randomUUID(),
      objective: "inspect",
      systemPrompt: "stable",
      observations: [],
      artifacts: {},
    };
    const explorer = bus.scoped({
      sessionId: turn.sessionId,
      agentRunId: turn.agentRunId,
      role: "explorer",
      groups: ["git"],
    });
    expect(explorer.list().map((tool) => tool.name)).toEqual(["git.diff"]);
    await expect(
      explorer.execute({ id: randomUUID(), name: "git.diff", group: "git", arguments: {} }, turn),
    ).resolves.toBe("diff");

    const coder = bus.scoped({
      sessionId: turn.sessionId,
      agentRunId: turn.agentRunId,
      role: "coder",
      groups: ["git"],
    });
    expect(coder.has("git.diff")).toBe(false);
    await expect(
      coder.execute({ id: randomUUID(), name: "git.diff", group: "git", arguments: {} }, turn),
    ).rejects.toThrow(/scoped toolset/);
  });
});
