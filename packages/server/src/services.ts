import { PluginBus } from "@scrapyard/plugins";
import { AgentDefinitionRegistry } from "./agents/definitions.js";
import { MultiAgentScheduler } from "./agents/multi-agent.js";
import { GitWorktreeBackend } from "./backends/git-worktree.js";
import { RepositoryRegistry } from "./backends/repository-registry.js";
import type { Settings } from "./config.js";
import { HookRunner } from "./hooks.js";
import { McpHub } from "./mcp/hub.js";
import { MetaHarness } from "./meta-harness.js";
import { OpenAICompatiblePlanningModel } from "./model/openai.js";
import { OpenAICompatibleAgentModel } from "./model/openai-agent.js";
import type { AgentModel, PlanningModel } from "./model/types.js";
import { CapabilityRouter, registerCorePlugins } from "./plugins/core-plugins.js";
import { ToolPolicy } from "./policy.js";
import { EventStore } from "./store/event-store.js";
import { WorkflowEngine } from "./workflow/engine.js";

export type Services = {
  store: EventStore;
  registry: RepositoryRegistry;
  backend: GitWorktreeBackend;
  engine: WorkflowEngine;
  agentDefinitions: AgentDefinitionRegistry;
  pluginBus: PluginBus;
  capabilityRouter: CapabilityRouter;
  multiAgent: MultiAgentScheduler;
  metaHarness: MetaHarness;
  mcpHub: McpHub;
  policy: ToolPolicy;
};

export function createServices(
  settings: Settings,
  planningModel?: PlanningModel,
  agentModel?: AgentModel,
): Services {
  const store = new EventStore(settings.databasePath);
  store.initialize();
  const registry = new RepositoryRegistry(settings.repositoryRoot);
  const backend = new GitWorktreeBackend(settings.worktreeRoot, settings.commandTimeoutSeconds);
  const model =
    planningModel ??
    new OpenAICompatiblePlanningModel(
      settings.modelBaseUrl,
      settings.modelName,
      settings.modelApiKey,
      settings.modelTimeoutSeconds,
    );
  const hookRunner = new HookRunner(backend, settings.manifestMaxBytes);
  const pluginBus = new PluginBus();
  const capabilityRouter = new CapabilityRouter();
  const mcpHub = new McpHub(settings.mcpServersJson);
  capabilityRouter.setProvider("mcp", mcpHub);
  registerCorePlugins(pluginBus, backend, store, hookRunner, capabilityRouter);
  const agentDefinitions = new AgentDefinitionRegistry();
  const policy = new ToolPolicy();
  const engine = new WorkflowEngine(store, registry, backend, hookRunner, model, policy);
  const subagentModel =
    agentModel ??
    new OpenAICompatibleAgentModel(
      settings.modelBaseUrl,
      settings.modelName,
      settings.modelApiKey,
      settings.modelTimeoutSeconds,
    );
  const multiAgent = new MultiAgentScheduler(
    store,
    backend,
    hookRunner,
    agentDefinitions,
    pluginBus,
    policy,
    engine,
    subagentModel,
  );
  const metaHarness = new MetaHarness(store, backend, hookRunner, policy, engine);
  return {
    store,
    registry,
    backend,
    engine,
    agentDefinitions,
    pluginBus,
    capabilityRouter,
    multiAgent,
    metaHarness,
    mcpHub,
    policy,
  };
}
