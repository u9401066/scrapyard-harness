import type { DshPlugin, PluginBus, ToolScope } from "@scrapyard/plugins";
import { termExecInputSchema, termSessionInputSchema } from "@scrapyard/protocol";
import { z } from "zod";
import type { SmartTerminalService } from "../terminal/service.js";

export function registerSmartTerminalPlugin(bus: PluginBus, terminal: SmartTerminalService): void {
  bus.register({
    name: "scrapyard.smart-terminal",
    version: "0.3.0",
    tools: [
      {
        name: "terminal.exec",
        implementation: "scrapyard.terminal.exec",
        group: "shell",
        description:
          "Run one finite non-PTY command with structured argv, timeout, folded output, and a durable log",
        readOnly: false,
        roles: ["coder", "verifier"],
        inputSchema: z.toJSONSchema(termExecInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope: ToolScope) =>
          terminal.exec(scope, termExecInputSchema.parse(arguments_)),
      },
      {
        name: "terminal.session",
        implementation: "scrapyard.terminal.session",
        group: "shell",
        description: "Manage a persistent PTY session: spawn, send, wait_for, snapshot, or kill",
        readOnly: false,
        roles: ["coder", "verifier"],
        inputSchema: z.toJSONSchema(termSessionInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope: ToolScope) =>
          terminal.session(scope, termSessionInputSchema.parse(arguments_)),
      },
    ],
  } satisfies DshPlugin);
}
