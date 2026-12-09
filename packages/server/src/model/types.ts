import type { PlanSpec } from "@scrapyard/protocol";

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
