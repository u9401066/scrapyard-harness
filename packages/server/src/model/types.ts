import type { KernelTurn } from "@scrapyard/kernel";
import type { AgentDefinition, KernelStep, PlanSpec } from "@scrapyard/protocol";

export type PlanGeneration = {
  plan: PlanSpec;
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
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
};

export interface AgentModel {
  readonly modelId: string;
  step(
    definition: AgentDefinition,
    turn: KernelTurn,
    tools: readonly AgentToolDescriptor[],
    signal?: AbortSignal,
  ): Promise<AgentStepGeneration>;
}
