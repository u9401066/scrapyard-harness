import type { KernelTurn } from "@scrapyard/kernel";
import type { AgentDefinition } from "@scrapyard/protocol";
import { z } from "zod";
import { type Settings, shouldUseLlamaContext } from "../config.js";
import type { ILlamaContextEngine } from "../context/llama.js";
import { OpenAICompatibleAgentModel } from "./openai-agent.js";
import type { AgentModel, AgentStepGeneration, AgentToolDescriptor } from "./types.js";

const routeTargetSchema = z
  .object({
    provider: z.enum(["auto", "openai", "llama-cpp"]).optional(),
    baseUrl: z.string().url().optional(),
    model: z.string().min(1),
    apiKey: z.string().min(1).optional(),
  })
  .strict();

const routesSchema = z.record(z.string().min(1), routeTargetSchema);

export class RoutedAgentModel implements AgentModel {
  readonly modelId: string;
  private readonly routes = new Map<string, AgentModel>();

  constructor(
    private readonly fallback: AgentModel,
    routesJson: string,
    settings: Settings,
    llamaContext: ILlamaContextEngine,
  ) {
    this.modelId = fallback.modelId;
    const trimmed = routesJson.trim();
    if (!trimmed || trimmed === "{}") {
      return;
    }
    const parsed = routesSchema.parse(JSON.parse(trimmed));
    for (const [routeName, target] of Object.entries(parsed)) {
      const baseUrl = target.baseUrl ?? settings.modelBaseUrl;
      const provider = target.provider ?? settings.modelProvider;
      const useLlama = shouldUseLlamaContext({
        modelProvider: provider,
        modelBaseUrl: baseUrl,
        llamaCppEndpoint: settings.llamaCppEndpoint,
      });
      this.routes.set(
        routeName,
        new OpenAICompatibleAgentModel(
          baseUrl,
          target.model,
          target.apiKey ?? settings.modelApiKey,
          settings.modelTimeoutSeconds,
          useLlama ? llamaContext : undefined,
          settings.modelStreaming,
        ),
      );
    }
  }

  hasRoute(routeName: string): boolean {
    return this.routes.has(routeName);
  }

  modelForRoute(routeName: string): AgentModel {
    return this.routes.get(routeName) ?? this.fallback;
  }

  async step(
    definition: AgentDefinition,
    turn: KernelTurn,
    tools: readonly AgentToolDescriptor[],
    signal?: AbortSignal,
  ): Promise<AgentStepGeneration> {
    const selected = this.modelForRoute(definition.modelRoute);
    return selected.step(definition, turn, tools, signal);
  }
}
