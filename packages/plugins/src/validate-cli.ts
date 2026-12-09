#!/usr/bin/env node
import path from "node:path";
import { AgentPluginLoader, AgentPluginRegistry } from "./agent-plugin.js";

const locations = process.argv.slice(2);
if (locations.length === 0) {
  process.stderr.write("usage: scrapyard-plugin-validate <path> [...paths]\n");
  process.exitCode = 2;
} else {
  const registry = new AgentPluginRegistry();
  const registryDiagnostics: import("./agent-plugin.js").AgentPluginDiagnostic[] = [];
  for (const location of locations) {
    registry.loadLocation(path.resolve(location));
  }
  const skillLoader = new AgentPluginLoader();
  for (const skillsRoot of [".agents", ".scrapyard"]) {
    const result = skillLoader.discoverSkills(path.resolve(skillsRoot));
    for (const diagnostic of result.diagnostics) {
      registryDiagnostics.push(diagnostic);
    }
  }
  const diagnostics = [...registry.diagnostics(), ...registryDiagnostics];
  for (const diagnostic of diagnostics) {
    process.stdout.write(
      `${diagnostic.severity.toUpperCase()} ${diagnostic.component} ${diagnostic.code} ${diagnostic.path ?? ""}: ${diagnostic.message}\n`,
    );
  }

  for (const plugin of registry.list()) {
    process.stdout.write(
      `VALID ${plugin.manifest.name}: ${plugin.skills.length} skills, ${plugin.mcpServers.length} MCP servers\n`,
    );
  }
  if (diagnostics.some((diagnostic) => diagnostic.severity === "error")) {
    process.exitCode = 1;
  }
}
