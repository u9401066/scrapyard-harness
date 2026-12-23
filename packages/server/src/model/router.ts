import type { KernelTurn } from "@scrapyard/kernel";
import type { AgentDefinition } from "@scrapyard/protocol";
import { z } from "zod";
import { type Settings, shouldUseLlamaContext } from "../config.js";
import type { ILlamaContextEngine } from "../context/llama.js";
import type { SessionControlService } from "../control/service.js";
import type { DeltaBus } from "../http/delta-bus.js";
import { validModelUrl } from "../local-network.js";
import type { AgentMessageCodec } from "../plugins/agent-messages.js";
import type { ReasoningAssistService } from "../reasoning/service.js";
import { validInferenceModel } from "./inference-catalog.js";
import { OpenAICompatibleAgentModel } from "./openai-agent.js";
import { outputBudgetSchema, outputPolicy } from "./output-budget.js";
import type {
  AgentModel,
  AgentStepGeneration,
  AgentToolDescriptor,
  ModelMeter,
  RejectionListener,
} from "./types.js";

const harnessProfileSchema = z
  .object({
    outputBudget: outputBudgetSchema.optional(),
    tokenizer: z.enum(["estimate", "llama-cpp"]).optional(),
    reviewModel: z.string().trim().max(200).refine(validInferenceModel).optional(),
    maxTools: z.number().int().min(4).max(24).optional(),
    patchStyle: z.enum(["auto", "search-replace", "unified"]).optional(),
    maxRepairRounds: z.number().int().min(0).max(5).optional(),
    contextWindow: z.number().int().min(1024).max(4_194_304).optional(),
    reserveTokens: z.number().int().positive().max(1_048_576).optional(),
    keepRecentTokens: z.number().int().nonnegative().max(2_097_152).optional(),
    compactionTriggerRatio: z.number().min(0.3).max(0.95).optional(),
  })
  .strict();
export type ModelHarnessProfile = z.infer<typeof harnessProfileSchema>;

const routeTargetSchema = z
  .object({
    provider: z.enum(["auto", "openai", "llama-cpp"]).optional(),
    baseUrl: z.string().refine(validModelUrl, "A local inference address is required").optional(),
    model: z.string().refine(validInferenceModel),
    apiKey: z.string().min(1).optional(),
    harnessProfile: harnessProfileSchema.optional(),
  })
  .strict();

const routesSchema = z.record(z.string().min(1), routeTargetSchema);
export function parseRoutes(input: string) {
  return routesSchema.parse(JSON.parse(input.trim() || "{}"));
}
export function routeConnection(settings: Settings, target: z.infer<typeof routeTargetSchema>) {
  const baseUrl = target.baseUrl ?? settings.modelBaseUrl;
  const apiKey =
    target.apiKey ??
    (new URL(baseUrl).origin === new URL(settings.modelBaseUrl).origin ? settings.modelApiKey : "");
  return { baseUrl, apiKey };
}

export class RoutedAgentModel implements AgentModel {
  readonly modelId: string;
  private readonly routes = new Map<string, AgentModel>();
  private readonly profiles = new Map<string, ModelHarnessProfile>();

  constructor(
    private readonly fallback: AgentModel,
    routesJson: string,
    settings: Settings,
    llamaContext: ILlamaContextEngine,
    deltaBus?: DeltaBus,
    reasoningAssist?: ReasoningAssistService,
    controls?: SessionControlService,
    codec?: AgentMessageCodec,
  ) {
    this.modelId = fallback.modelId;
    const trimmed = routesJson.trim();
    if (!trimmed || trimmed === "{}") {
      return;
    }
    const parsed = parseRoutes(trimmed);
    for (const [routeName, target] of Object.entries(parsed)) {
      const { baseUrl, apiKey } = routeConnection(settings, target);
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
          apiKey,
          settings.modelTimeoutSeconds,
          useLlama ? llamaContext : undefined,
          settings.modelStreaming,
          deltaBus,
          reasoningAssist,
          controls,
          codec,
          outputPolicy(settings, target.harnessProfile),
        ),
      );
      if (target.harnessProfile) {
        this.profiles.set(routeName, target.harnessProfile);
      }
    }
  }

  hasRoute(routeName: string): boolean {
    return this.routes.has(routeName);
  }

  profileForRoute(routeName: string): ModelHarnessProfile | null {
    return this.profiles.get(routeName) ?? null;
  }

  modelForRoute(routeName: string): AgentModel {
    return this.routes.get(routeName) ?? this.fallback;
  }

  async step(
    definition: AgentDefinition,
    turn: KernelTurn,
    tools: readonly AgentToolDescriptor[],
    signal?: AbortSignal,
    onRejected?: RejectionListener,
    meter?: ModelMeter,
  ): Promise<AgentStepGeneration> {
    const selected = this.modelForRoute(definition.modelRoute);
    const profile = this.profileForRoute(definition.modelRoute);
    const boundedTools =
      profile?.maxTools && tools.length > profile.maxTools
        ? tools.slice(0, profile.maxTools)
        : tools;
    const enrichedTurn =
      profile?.patchStyle &&
      profile.patchStyle !== "auto" &&
      turn.artifacts.preferredPatchStyle === undefined
        ? {
            ...turn,
            artifacts: {
              ...turn.artifacts,
              preferredPatchStyle: profile.patchStyle,
            },
          }
        : turn;
    return selected.step(definition, enrichedTurn, boundedTools, signal, onRejected, meter);
  }
}
