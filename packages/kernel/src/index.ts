import { randomUUID } from "node:crypto";
import { type KernelStep, kernelStepSchema, type ToolRequest } from "@scrapyard/protocol";

export type ToolObservation = {
  callId: string;
  name: string;
  arguments?: Record<string, unknown>;
  output: unknown;
  ok: boolean;
  error?: string;
};

export type KernelTurn = {
  sessionId: string;
  agentRunId: string;
  objective: string;
  systemPrompt: string;
  observations: ToolObservation[];
  artifacts: Record<string, unknown>;
};

export interface StepModel {
  next(turn: KernelTurn): Promise<KernelStep>;
}

export interface ToolExecutor {
  has(name: string): boolean;
  execute(call: ToolRequest, turn: KernelTurn): Promise<unknown>;
}

export type KernelResult = {
  content: string;
  artifact: Record<string, unknown> | null;
  observations: ToolObservation[];
  steps: number;
};

export type KernelOptions = {
  maxSteps?: number;
  onStep?: (step: KernelStep, turn: KernelTurn) => void | Promise<void>;
};

/**
 * Pi-style agent loop: one fixed prompt prefix, one step producer, one scoped
 * tool executor. Domain-specific behavior stays in plugins and agent definitions.
 */
export class MicroKernel {
  constructor(
    private readonly model: StepModel,
    private readonly tools: ToolExecutor,
    private readonly options: KernelOptions = {},
  ) {}

  async run(turn: Omit<KernelTurn, "observations">): Promise<KernelResult> {
    const observations: ToolObservation[] = [];
    const maxSteps = this.options.maxSteps ?? 24;
    for (let stepNumber = 1; stepNumber <= maxSteps; stepNumber += 1) {
      const current: KernelTurn = { ...turn, observations };
      const step = kernelStepSchema.parse(await this.model.next(current));
      await this.options.onStep?.(step, current);
      if (step.type === "final") {
        return {
          content: step.content,
          artifact: step.artifact,
          observations,
          steps: stepNumber,
        };
      }
      if (!this.tools.has(step.call.name)) {
        observations.push({
          callId: step.call.id,
          name: step.call.name,
          arguments: step.call.arguments,
          ok: false,
          output: null,
          error: "tool is not available in this scoped context",
        });
        continue;
      }
      try {
        const output = await this.tools.execute(step.call, current);
        observations.push({
          callId: step.call.id || randomUUID(),
          name: step.call.name,
          arguments: step.call.arguments,
          output,
          ok: true,
        });
      } catch (error) {
        observations.push({
          callId: step.call.id,
          name: step.call.name,
          arguments: step.call.arguments,
          output: null,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    throw new Error(`kernel exceeded ${maxSteps} steps without a final response`);
  }
}
