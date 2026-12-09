import { GitWorktreeBackend } from "./backends/git-worktree.js";
import { RepositoryRegistry } from "./backends/repository-registry.js";
import type { Settings } from "./config.js";
import { HookRunner } from "./hooks.js";
import { OpenAICompatiblePlanningModel } from "./model/openai.js";
import type { PlanningModel } from "./model/types.js";
import { EventStore } from "./store/event-store.js";
import { WorkflowEngine } from "./workflow/engine.js";

export type Services = {
  store: EventStore;
  registry: RepositoryRegistry;
  backend: GitWorktreeBackend;
  engine: WorkflowEngine;
};

export function createServices(settings: Settings, planningModel?: PlanningModel): Services {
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
  const engine = new WorkflowEngine(store, registry, backend, hookRunner, model);
  return { store, registry, backend, engine };
}
