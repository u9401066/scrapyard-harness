// SPDX-License-Identifier: Apache-2.0
// Isolate one variable. For each marker use search when available, otherwise scan
// the same three candidate files in order. Compare exact locations and call cost.
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MicroKernel } from "@scrapyard/kernel";
import { execa } from "execa";
import { z } from "zod";
import { createServices } from "../src/services.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

const files = ["cart.ts", "catalog.ts", "stock.ts"];
const markers = ["serviceCyan", "serviceAmber", "serviceLime"];
const plugin = "scrapyard-code-search";
const search = "code_search.search";
const read = "filesystem.read_file";

export async function probeAssembly() {
  const f = await fixtureWorkspace();
  let services: ReturnType<typeof createServices> | undefined;
  try {
    const cwd = f.repoPath;
    for (const [i, file] of files.entries())
      await writeFile(path.join(cwd, file), "export const " + markers[i] + " = true;\n");
    await execa("git", ["add", "--", ...files], { cwd });
    await execa("git", ["commit", "-m", "synthetic lookup fixture"], { cwd });
    services = createServices(f.settings, new FakePlanningModel());
    const { engine, store, integrations, pluginBus, agentDefinitions, inspectPlugins } = services;
    const agent = agentDefinitions.get("coder");
    const session = await engine.createSession("demo");
    const sessionId = session.id;
    const rows: {
      task: number;
      enabled: boolean;
      completed: boolean;
      exact: boolean;
      calls: number;
      errors: number;
    }[] = [];
    for (const [i, query] of markers.entries()) {
      for (const enabled of i % 2 ? [true, false] : [false, true]) {
        integrations.set(sessionId, "plugin", plugin, enabled);
        const agentRunId = store.createAgentRun({
          sessionId,
          role: agent.role,
          modelId: "offline",
          worktreePath: session.worktreePath,
        });
        const route = inspectPlugins("Locate a definition").agents.find(
          (a) => a.name === agent.name,
        );
        if (!route) throw Error("Missing coder route");
        const tools = integrations.scoped(pluginBus, {
          sessionId,
          agentRunId,
          role: agent.role,
          groups: agent.toolGroups,
          toolNames: route.selected,
        });
        if (!tools.has(read) || tools.has(search) !== enabled) throw Error("Invalid ablation");
        const result = await new MicroKernel(
          {
            async next({ observations }) {
              const last = observations.at(-1);
              let found: string | undefined;
              if (last?.ok && last.name === search) {
                const matches = z
                  .object({ matches: z.array(z.object({ file: z.string() })) })
                  .parse(last.output).matches;
                if (matches.length === 1) found = matches[0]?.file;
              } else if (last?.ok && typeof last.output === "string" && last.output.includes(query))
                found = String(last.arguments?.path);
              if (
                found ||
                last?.name === search ||
                last?.ok === false ||
                observations.length === files.length
              )
                return { type: "final", content: found ?? "", artifact: null };
              return {
                type: "tool",
                call: tools.has(search)
                  ? {
                      id: randomUUID(),
                      name: search,
                      group: "search",
                      arguments: { query, mode: "text" },
                    }
                  : {
                      id: randomUUID(),
                      name: read,
                      group: "filesystem",
                      arguments: { path: files[observations.length] },
                    },
              };
            },
          },
          tools,
          { maxSteps: 4 },
        ).run({
          sessionId,
          agentRunId,
          objective: "Locate a definition",
          systemPrompt: "",
          artifacts: {},
        });
        rows.push({
          task: i,
          enabled,
          completed: !!result.content,
          exact: result.content === files[i],
          calls: result.observations.length,
          errors: result.observations.filter((o) => !o.ok).length,
        });
      }
    }
    const totals = [false, true].map((enabled) => {
      const group = rows.filter((r) => r.enabled === enabled);
      return {
        enabled,
        attempted: group.length,
        completed: group.filter((r) => r.completed).length,
        exact: group.filter((r) => r.exact).length,
        calls: group.reduce((sum, r) => sum + r.calls, 0),
        errors: group.reduce((sum, r) => sum + r.errors, 0),
      };
    });
    const regressed = rows.filter(
      (r) => !r.enabled && r.exact && rows.some((t) => t.enabled && t.task === r.task && !t.exact),
    ).length;
    return {
      suite: "locate-symbol-v1",
      plugin,
      version: services.agentPlugins.get(plugin)?.manifest.version,
      mode: "scripted",
      totals,
      regressed,
      rows,
    };
  } finally {
    services?.store.close();
    await f.cleanup();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await probeAssembly()));
}
