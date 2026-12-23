import type { KernelTurn } from "@scrapyard/kernel";
import type {
  AgentDefinition,
  ContextMeter,
  ContextWindowPlan,
  KernelStep,
  ModelResponseRejection,
  PlannerGuidance,
  PlanSpec,
} from "@scrapyard/protocol";
import type { OutputHistory, OutputRejection } from "./output-budget.js";
import type { Thinking } from "./thinking.js";

export type PlanGeneration = {
  plan: PlanSpec;
  guidance?: PlannerGuidance[];
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
};

export type ModelUsage = Pick<PlanGeneration, "promptTokens" | "cachedTokens" | "completionTokens">;
export interface ModelMeter {
  readonly thinking?: Thinking;
  readonly outputHistory?: OutputHistory;
  remainingTokens?(): number | undefined;
  /** Cumulative charged completions for this run, excluding prompts. */
  outputTokensUsed?(): number;
  recordOutputLimit?(rejection: OutputRejection): void;
  readonly promptMeter?: ContextMeter | undefined;
  recordPlan?(plan: ContextWindowPlan): void;
  beforeRequest(inputTokens?: number): void;
  charge(usage: ModelUsage): void;
}

export interface PlanningModel {
  readonly modelId: string;
  generatePlan(
    objective: string,
    repositorySummary: string,
    meter?: ModelMeter,
    signal?: AbortSignal,
  ): Promise<PlanGeneration>;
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
    meter?: ModelMeter,
  ): Promise<AgentStepGeneration>;
}
