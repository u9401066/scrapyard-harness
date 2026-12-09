import type { KernelTurn, ToolExecutor } from "@scrapyard/kernel";
import type { AgentRole, ToolGroup, ToolRequest } from "@scrapyard/protocol";

export * from "./agent-plugin.js";

export type ToolScope = {
  sessionId: string;
  agentRunId: string;
  role: AgentRole;
  groups: readonly ToolGroup[];
  toolNames?: readonly string[];
};

export type DshTool = {
  name: string;
  group: ToolGroup;
  description: string;
  implementation?: string;
  readOnly: boolean;
  roles?: readonly AgentRole[];
  inputSchema?: Record<string, unknown>;
  execute: (arguments_: Record<string, unknown>, scope: ToolScope) => Promise<unknown>;
};

export type DshPlugin = {
  name: string;
  version: string;
  tools: readonly DshTool[];
};

export class PluginBus implements ToolExecutor {
  private readonly tools = new Map<string, DshTool>();
  private scope: ToolScope | null = null;

  register(plugin: DshPlugin): void {
    for (const tool of plugin.tools) {
      if (this.tools.has(tool.name)) {
        throw new Error(`duplicate DSH tool name ${JSON.stringify(tool.name)}`);
      }
      this.tools.set(tool.name, tool);
    }
  }

  scoped(scope: ToolScope): PluginBus {
    const scoped = new PluginBus();
    for (const tool of this.tools.values()) {
      scoped.tools.set(tool.name, tool);
    }
    scoped.scope = scope;
    return scoped;
  }

  list(): DshTool[] {
    if (!this.scope) {
      return [...this.tools.values()];
    }
    return [...this.tools.values()].filter((tool) => this.isAllowed(tool));
  }

  has(name: string): boolean {
    const tool = this.tools.get(name);
    return tool !== undefined && this.isAllowed(tool);
  }

  isReadOnly(name: string): boolean {
    const tool = this.tools.get(name);
    return tool !== undefined && this.isAllowed(tool) && tool.readOnly;
  }

  async execute(call: ToolRequest, turn: KernelTurn): Promise<unknown> {
    const tool = this.tools.get(call.name);
    if (!tool || !this.isAllowed(tool)) {
      throw new Error(`tool ${JSON.stringify(call.name)} is outside the scoped toolset`);
    }
    const scope: ToolScope = this.scope ?? {
      sessionId: turn.sessionId,
      agentRunId: turn.agentRunId,
      role: "custom",
      groups: [tool.group],
    };
    return tool.execute(call.arguments, scope);
  }

  private isAllowed(tool: DshTool): boolean {
    if (!this.scope) {
      return true;
    }
    return (
      this.scope.groups.includes(tool.group) &&
      (this.scope.toolNames === undefined || this.scope.toolNames.includes(tool.name)) &&
      (tool.roles === undefined || tool.roles.includes(this.scope.role))
    );
  }
}
