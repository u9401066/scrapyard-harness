import { existsSync } from "node:fs";
import path from "node:path";
import { AgentPluginRegistry, PluginBus } from "@scrapyard/plugins";
import { AgentDefinitionRegistry } from "./agents/definitions.js";
import { MultiAgentScheduler } from "./agents/multi-agent.js";
import { InteractiveApprovalGate } from "./approvals/gate.js";
import { GitWorktreeBackend } from "./backends/git-worktree.js";
import { RepositoryRegistry } from "./backends/repository-registry.js";
import { CodeHygieneService } from "./code-hygiene/service.js";
import { CodeMutationService } from "./code-mutate/service.js";
import { StructuralDiffService } from "./code-review/structural-diff.js";
import { registerCodeSearchPlugin } from "./code-search/plugin.js";
import { CodeSearchService } from "./code-search/service.js";
import { TypeScriptLanguageService } from "./code-search/typescript-language-service.js";
import { type Settings, shouldUseLlamaContext } from "./config.js";
import { LlamaContextEngine } from "./context/llama.js";
import { SessionControlService } from "./control/service.js";
import { GitWorkflowService } from "./git-workflow/service.js";
import { ProjectSources } from "./github/projects.js";
import { GithubCollaborationService } from "./github/service.js";
import { LivingGoalService } from "./goals/service.js";
import { HookRunner } from "./hooks.js";
import { DeltaBus } from "./http/delta-bus.js";
import { InstructionLoader } from "./instructions.js";
import { LspProviderRegistry } from "./lsp/registry.js";
import { StdioLspProvider } from "./lsp/stdio-provider.js";
import { DiagnosticVerifier } from "./lsp-verify/diagnostic-diff.js";
import { LspVerifyService } from "./lsp-verify/service.js";
import { McpHub } from "./mcp/hub.js";
import { MetaHarness } from "./meta-harness.js";
import { OpenAICompatiblePlanningModel } from "./model/openai.js";
import { OpenAICompatibleAgentModel } from "./model/openai-agent.js";
import { outputPolicy } from "./model/output-budget.js";
import { RoutedAgentModel } from "./model/router.js";
import type { AgentModel, PlanningModel } from "./model/types.js";
import { type AgentMessageCodec, loadAgentMessages } from "./plugins/agent-messages.js";
import { inspectPlugins } from "./plugins/capabilities.js";
import { registerCodeHygienePlugin } from "./plugins/code-hygiene.js";
import { registerCodeMutationPlugin } from "./plugins/code-mutate.js";
import { CapabilityRouter, registerCorePlugins } from "./plugins/core-plugins.js";
import { registerGitWorkflowPlugin } from "./plugins/git-workflow.js";
import { registerGithubPlugin } from "./plugins/github.js";
import { registerGoalModePlugin } from "./plugins/goal-mode.js";
import { IntegrationAccess, type ScopeAgentTools } from "./plugins/integration-access.js";
import { registerLspVerifyPlugin } from "./plugins/lsp-verify.js";
import { registerReasoningAssistPlugin } from "./plugins/reasoning-assist.js";
import { registerSmartTerminalPlugin } from "./plugins/smart-terminal.js";
import { ToolPolicy } from "./policy.js";
import { PromptRegistry } from "./prompts/registry.js";
import { ReasoningAssistService } from "./reasoning/service.js";
import { SystemOneReasoningAdvisor } from "./reasoning/systemone-advisor.js";
import { SkillRuntime } from "./skills/runtime.js";
import { EventStore } from "./store/event-store.js";
import { RemoteTerminalBackend } from "./terminal/backend.js";
import { TerminalExecRunner } from "./terminal/exec-runner.js";
import { PtySessionManager } from "./terminal/pty-manager.js";
import { SmartTerminalService } from "./terminal/service.js";
import { WorkflowEngine } from "./workflow/engine.js";

export type Services = {
  store: EventStore;
  deltaBus: DeltaBus;
  registry: RepositoryRegistry;
  projectSources: ProjectSources;
  backend: GitWorktreeBackend;
  engine: WorkflowEngine;
  agentDefinitions: AgentDefinitionRegistry;
  integrations: IntegrationAccess;
  hookRunner: HookRunner;
  pluginBus: PluginBus;
  agentPlugins: AgentPluginRegistry;
  inspectPlugins: (objective?: string) => ReturnType<typeof inspectPlugins>;
  messageCodec: AgentMessageCodec;
  capabilityRouter: CapabilityRouter;
  multiAgent: MultiAgentScheduler;
  metaHarness: MetaHarness;
  mcpHub: McpHub;
  policy: ToolPolicy;
  approvals: InteractiveApprovalGate;
  controls: SessionControlService;
  goals: LivingGoalService | null;
  reasoningAssist: ReasoningAssistService | null;
  codeSearch: CodeSearchService | null;
  codeMutation: CodeMutationService | null;
  lspVerify: LspVerifyService | null;
  prompts: PromptRegistry;
  lspProviders: LspProviderRegistry;
  skills: SkillRuntime;
  smartTerminal: SmartTerminalService | null;
  llamaContext: LlamaContextEngine;
  structuralDiff: StructuralDiffService | null;
  codeHygiene: CodeHygieneService;
  gitWorkflow: GitWorkflowService | null;
  github: GithubCollaborationService | null;
};

export function createServices(
  settings: Settings,
  planningModel?: PlanningModel,
  agentModel?: AgentModel,
): Services {
  const deltaBus = new DeltaBus();
  const registry = new RepositoryRegistry(settings.repositoryRoot);
  const backend = new GitWorktreeBackend(settings.worktreeRoot, settings.commandTimeoutSeconds);
  const llamaContext = new LlamaContextEngine(
    settings.llamaCppEndpoint,
    settings.llamaOrchestratorSlot,
    settings.llamaSubagentSlots,
  );
  const modelContext = shouldUseLlamaContext(settings) ? llamaContext : undefined;
  const model =
    planningModel ??
    new OpenAICompatiblePlanningModel(
      settings.modelBaseUrl,
      settings.modelName,
      settings.modelApiKey,
      settings.modelTimeoutSeconds,
      modelContext,
      outputPolicy(settings),
    );
  const codeHygiene = new CodeHygieneService(backend);
  const hookRunner = new HookRunner(backend, settings.manifestMaxBytes, codeHygiene);
  const agentPlugins = new AgentPluginRegistry();
  for (const location of settings.pluginPaths) {
    const resolvedLocation = path.isAbsolute(location)
      ? location
      : path.resolve(process.cwd(), location);
    if (!existsSync(resolvedLocation)) {
      throw new Error(
        `configured plugin path does not exist: ${JSON.stringify(resolvedLocation)} (set SCRAPYARD_PLUGIN_PATHS to a valid plugins directory)`,
      );
    }
    agentPlugins.loadLocation(resolvedLocation);
  }
  const messageCodec = loadAgentMessages(agentPlugins);
  const contextPlugin = agentPlugins.get("scrapyard-context");
  const contextManagement = contextPlugin?.harnessExtension?.contextManagement;
  if (contextPlugin && !contextManagement)
    throw new Error("Invalid scrapyard-context configuration");
  const store = new EventStore(settings.databasePath);
  store.initialize();
  // Tier 2 (User-Level Agent Plugins, e.g. ~/.scrapyard/plugins/{pubmed-search,nsforge-mcp,asset-aware-mcp}):
  // loaded automatically if present; silently skipped if not yet created.
  if (settings.userPluginDir && existsSync(settings.userPluginDir)) {
    agentPlugins.loadLocation(settings.userPluginDir);
  }
  const structuralDiff = agentPlugins
    .get("scrapyard-structural-review")
    ?.harnessExtension?.reviewProviders.some((provider) => provider.kind === "typescript-symbol")
    ? new StructuralDiffService(backend)
    : null;
  const pluginBus = new PluginBus();
  const capabilityRouter = new CapabilityRouter();
  const mcpHub = new McpHub(settings.mcpServersJson, settings.pluginDataDir);
  mcpHub.registerPlugins(agentPlugins);
  const lspProviders = new LspProviderRegistry();
  capabilityRouter.setProvider("lsp", lspProviders);
  for (const plugin of agentPlugins.list()) {
    for (const provider of plugin.harnessExtension?.lspProviders ?? []) {
      if (provider.kind !== "stdio" || !provider.command) {
        continue;
      }
      lspProviders.register(
        new StdioLspProvider(
          {
            id: provider.id,
            languages: provider.languages,
            operations: provider.operations,
            priority: provider.priority,
            command: provider.command,
            args: provider.args ?? [],
            ...(provider.env ? { environment: provider.env } : {}),
            pluginRoot: plugin.root,
            pluginDataDir: path.join(settings.pluginDataDir, plugin.manifest.name, provider.id),
          },
          store,
        ),
      );
    }
  }
  capabilityRouter.setProvider("mcp", mcpHub);
  const skills = new SkillRuntime(agentPlugins);
  registerCorePlugins(pluginBus, backend, store, hookRunner, skills, capabilityRouter);
  const agentDefinitions = new AgentDefinitionRegistry();
  const prompts = new PromptRegistry();
  for (const plugin of agentPlugins.list()) {
    if (plugin.harnessExtension) {
      agentDefinitions.loadInstalledDefinitions(
        plugin.harnessExtension.agentPaths,
        plugin.manifest.name,
      );
    }
    prompts.registerPlugin(plugin);
  }
  const policy = new ToolPolicy();
  const approvals = new InteractiveApprovalGate(store);
  const controls = new SessionControlService(store, deltaBus);
  const reasoningAdvisor = settings.reasoningCriticUrl
    ? new SystemOneReasoningAdvisor({
        criticUrl: settings.reasoningCriticUrl,
        ...(settings.reasoningCriticModel ? { model: settings.reasoningCriticModel } : {}),
        ...(settings.reasoningChecksJson ? { checksJson: settings.reasoningChecksJson } : {}),
      })
    : undefined;
  const reasoningAssist = agentPlugins.get("scrapyard-reasoning-assist")
    ? new ReasoningAssistService(store, deltaBus, {
        maxReasoningChars: settings.maxReasoningChars,
        ...(reasoningAdvisor ? { advisor: reasoningAdvisor } : {}),
      })
    : null;
  if (reasoningAssist) {
    registerReasoningAssistPlugin(pluginBus, reasoningAssist);
  }
  const engine = new WorkflowEngine(
    store,
    registry,
    backend,
    hookRunner,
    model,
    policy,
    undefined,
    settings.maxTokensPerSession,
  );
  const subagentModel =
    agentModel ??
    new RoutedAgentModel(
      new OpenAICompatibleAgentModel(
        settings.modelBaseUrl,
        settings.modelName,
        settings.modelApiKey,
        settings.modelTimeoutSeconds,
        modelContext,
        settings.modelStreaming,
        deltaBus,
        reasoningAssist ?? undefined,
        controls,
        messageCodec,
        outputPolicy(settings),
      ),
      settings.modelRoutesJson,
      settings,
      llamaContext,
      deltaBus,
      reasoningAssist ?? undefined,
      controls,
      messageCodec,
    );
  const codeSearch = agentPlugins.get("scrapyard-code-search")
    ? new CodeSearchService(store, lspProviders, skills)
    : null;
  if (codeSearch) {
    registerCodeSearchPlugin(pluginBus, codeSearch);
  }
  const smartTerminal = agentPlugins.get("scrapyard-smart-terminal")
    ? new SmartTerminalService(
        store,
        new RemoteTerminalBackend(
          new TerminalExecRunner(path.join(settings.dataDir, "terminal-logs"), deltaBus),
          new PtySessionManager(),
        ),
      )
    : null;
  if (smartTerminal) {
    registerSmartTerminalPlugin(pluginBus, smartTerminal);
  }
  if (agentPlugins.get("scrapyard-code-hygiene")) {
    registerCodeHygienePlugin(pluginBus, codeHygiene, store);
  }
  const gitWorkflow = agentPlugins.get("scrapyard-git-workflow")
    ? new GitWorkflowService(store, backend, codeHygiene)
    : null;
  if (gitWorkflow) {
    registerGitWorkflowPlugin(pluginBus, gitWorkflow);
  }
  const github = agentPlugins.get("scrapyard-github")
    ? new GithubCollaborationService(
        store,
        backend,
        gitWorkflow ?? new GitWorkflowService(store, backend, codeHygiene),
        settings.githubEnabled,
      )
    : null;
  if (github) {
    registerGithubPlugin(pluginBus, github);
  }
  // Resolve the inventory on use, after the goal plugin itself has registered.
  const scopeAgentTools: ScopeAgentTools = (scope, signals, eligible) =>
    integrations.scoped(pluginBus, scope, signals, eligible);
  const goals = agentPlugins.get("scrapyard-goal-mode")
    ? new LivingGoalService(
        store,
        backend,
        agentDefinitions,
        scopeAgentTools,
        subagentModel,
        structuralDiff,
        approvals,
        settings.maxTokensPerSession,
      )
    : null;
  if (goals) {
    registerGoalModePlugin(pluginBus, goals);
  }
  const typeScriptService = new TypeScriptLanguageService();
  const diagnosticVerifier = new DiagnosticVerifier(
    store,
    backend,
    lspProviders,
    typeScriptService,
  );
  const lspVerify = agentPlugins.get("scrapyard-lsp-verify")
    ? new LspVerifyService(store, engine, diagnosticVerifier, typeScriptService)
    : null;
  const codeMutation = agentPlugins.get("scrapyard-code-mutate")
    ? new CodeMutationService(store, engine, diagnosticVerifier, typeScriptService)
    : null;
  if (lspVerify) {
    registerLspVerifyPlugin(pluginBus, lspVerify);
  }
  if (codeMutation) {
    registerCodeMutationPlugin(pluginBus, codeMutation);
  }
  const hasMcpServers =
    agentPlugins.list().some((plugin) => plugin.mcpServers.length > 0) ||
    (settings.mcpServersJson.trim() !== "" && settings.mcpServersJson.trim() !== "[]");
  const inspect = (objective?: string) =>
    inspectPlugins(
      agentPlugins,
      pluginBus,
      agentDefinitions,
      { githubEnabled: settings.githubEnabled, hasMcpServers },
      objective,
    );
  const inventory = inspect();
  const integrations = new IntegrationAccess(store, inventory, mcpHub.listServers());
  mcpHub.setSessionRestrictions((id) => integrations.state(id).mcp);
  for (const issue of inventory.issues) {
    agentPlugins.addDiagnostic(issue.owner ?? undefined, {
      severity: issue.owner ? "error" : "warning",
      component: "extension",
      code: issue.code,
      message: issue.code + " " + issue.target,
    });
  }
  const multiAgent = new MultiAgentScheduler(
    store,
    backend,
    hookRunner,
    agentDefinitions,
    scopeAgentTools,
    policy,
    engine,
    subagentModel,
    skills,
    structuralDiff,
    messageCodec,
    new InstructionLoader(),
    {
      ...(settings.maxTokensPerSession !== undefined
        ? { maxTokensPerSession: settings.maxTokensPerSession }
        : {}),
      diagnosticVerifier,
      defaultProfile: settings.executionProfile,
      maxRepairRounds: settings.maxRepairRounds,
      compactionTriggerChars: settings.compactionTriggerChars,
      ...(contextManagement ? { contextManagement } : {}),
      contextBudget: settings.contextBudget,
      contextReview: settings.contextReview === true,
      maxReasoningChars: settings.maxReasoningChars,
      githubEnabled: settings.githubEnabled,
      hasMcpServers,
      controls,
    },
  );
  const metaHarness = new MetaHarness(store, backend, hookRunner, policy, engine);
  return {
    store,
    deltaBus,
    registry,
    projectSources: new ProjectSources(registry, store, settings.projectGithub === true),
    backend,
    engine,
    agentDefinitions,
    pluginBus,
    capabilityRouter,
    agentPlugins,
    inspectPlugins: inspect,
    integrations,
    hookRunner,
    messageCodec,
    multiAgent,
    metaHarness,
    mcpHub,
    policy,
    approvals,
    controls,
    goals,
    reasoningAssist,
    prompts,
    lspProviders,
    codeSearch,
    skills,
    smartTerminal,
    lspVerify,
    codeMutation,
    llamaContext,
    structuralDiff,
    codeHygiene,
    gitWorkflow,
    github,
  };
}
