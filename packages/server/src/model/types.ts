import type { KernelTurn } from "@scrapyard/kernel";
import type {
  AgentDefinition,
  KernelStep,
  ModelResponseRejection,
  PlannerGuidance,
  PlanSpec,
} from "@scrapyard/protocol";

export type PlanGeneration = {
  plan: PlanSpec;
  guidance?: PlannerGuidance[];
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
};

export interface PlanningModel {
  readonly modelId: string;
  generatePlan(objective: string, repositorySummary: string): Promise<PlanGeneration>;
}

export type AgentToolDescriptor = {
  name: string;
  group: string;
  description: string;
  readOnly: boolean;
  inputSchema?: Record<string, unknown>;
};

export type AgentStepGeneration = {
  step: KernelStep;
  /** Provider measurement for one request only. Aggregate retry usage stays separate. */
  singlePromptTokens?: number;
  singleCachedTokens?: number;
  firstDeltaMs?: number;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
};

export type RejectionListener = (rejection: ModelResponseRejection) => void;

export interface AgentModel {
  readonly modelId: string;
  step(
    definition: AgentDefinition,
    turn: KernelTurn,
    tools: readonly AgentToolDescriptor[],
    signal?: AbortSignal,
    onRejected?: RejectionListener,
  ): Promise<AgentStepGeneration>;
}
