import { randomUUID } from "node:crypto";
import { type KernelStep, kernelStepSchema, type ToolRequest } from "@scrapyard/protocol";

export type ToolObservation = {
  callId: string;
  name: string;
  arguments?: Record<string, unknown>;
  stepIndex?: number;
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
  steering?: string[];
};

export interface StepModel {
  next(turn: KernelTurn, signal?: AbortSignal): Promise<KernelStep>;
}

export interface ToolExecutor {
  has(name: string): boolean;
  isReadOnly?(name: string): boolean;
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
  signal?: AbortSignal;
  doomLoopThreshold?: number;
  onBeforeStep?: (turn: KernelTurn) => Promise<string[] | undefined> | string[] | undefined;
  onStep?: (step: KernelStep, turn: KernelTurn) => void | Promise<void>;
};

/**
 * Pi-style agent loop: one fixed prompt prefix, one step producer, one scoped
 * tool executor. Supports parallel read-only tool calls, mid-loop steering,
 * AbortSignal cancellation, and deterministic doom-loop protection.
 */
export class MicroKernel {
  constructor(
    private readonly model: StepModel,
    private readonly tools: ToolExecutor,
    private readonly options: KernelOptions = {},
  ) {}

  async run(turn: Omit<KernelTurn, "observations">): Promise<KernelResult> {
    const observations: ToolObservation[] = [];
    const steering: string[] = [...(turn.steering ?? [])];
    const maxSteps = this.options.maxSteps ?? 24;
    const doomLoopThreshold = this.options.doomLoopThreshold ?? 3;
    const consecutiveFailures = new Map<string, number>();

    for (let stepNumber = 1; stepNumber <= maxSteps; stepNumber += 1) {
      if (this.options.signal?.aborted) {
        throw new Error("kernel execution was aborted");
      }
      const current: KernelTurn = { ...turn, observations, steering };
      const incoming = await this.options.onBeforeStep?.(current);
      if (incoming && incoming.length > 0) {
        steering.push(...incoming);
      }
      const step = kernelStepSchema.parse(await this.model.next(current, this.options.signal));
      if (this.options.signal?.aborted) {
        throw new Error("kernel execution was aborted");
      }
      await this.options.onStep?.(step, current);
      if (step.type === "final") {
        return {
          content: step.content,
          artifact: step.artifact,
          observations,
          steps: stepNumber,
        };
      }
      const calls = step.calls && step.calls.length > 0 ? step.calls : [step.call];
      const canRunParallel =
        calls.length > 1 &&
        calls.every(
          (call) => this.tools.has(call.name) && this.tools.isReadOnly?.(call.name) === true,
        );

      if (canRunParallel) {
        const batch = await Promise.all(
          calls.map((call) =>
            this.executeOne(call, current, stepNumber, consecutiveFailures, doomLoopThreshold),
          ),
        );
        observations.push(...batch);
      } else {
        for (const call of calls) {
          const observation = await this.executeOne(
            call,
            current,
            stepNumber,
            consecutiveFailures,
            doomLoopThreshold,
          );
          observations.push(observation);
          if (!observation.ok && this.tools.isReadOnly?.(call.name) !== true) {
            break;
          }
        }
      }
    }
    throw new Error(`kernel exceeded ${maxSteps} steps without a final response`);
  }

  private async executeOne(
    call: ToolRequest,
    turn: KernelTurn,
    stepIndex: number,
    consecutiveFailures: Map<string, number>,
    doomLoopThreshold: number,
  ): Promise<ToolObservation> {
    const callId = call.id || randomUUID();
    if (!this.tools.has(call.name)) {
      return {
        callId,
        name: call.name,
        arguments: call.arguments,
        stepIndex,
        ok: false,
        output: null,
        error: "tool is not available in this scoped context",
      };
    }
    const fingerprint = `${call.name}:${stableJson(call.arguments)}`;
    const priorFailures = consecutiveFailures.get(fingerprint) ?? 0;
    if (priorFailures >= doomLoopThreshold) {
      return {
        callId,
        name: call.name,
        arguments: call.arguments,
        stepIndex,
        ok: false,
        output: null,
        error: `doom-loop guard blocked repeated failing call to ${call.name} (${priorFailures} consecutive identical failures); change strategy or return a final response`,
      };
    }
    try {
      const output = await this.tools.execute(call, turn);
      consecutiveFailures.delete(fingerprint);
      return {
        callId,
        name: call.name,
        arguments: call.arguments,
        stepIndex,
        output,
        ok: true,
      };
    } catch (error) {
      consecutiveFailures.set(fingerprint, priorFailures + 1);
      return {
        callId,
        name: call.name,
        arguments: call.arguments,
        stepIndex,
        output: null,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
}
