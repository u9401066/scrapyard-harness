import { randomUUID } from "node:crypto";
import {
  type KernelFailure,
  type KernelStep,
  kernelStepSchema,
  type ToolRequest,
} from "@scrapyard/protocol";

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
  onToolSuccess?: (tool: string) => void | Promise<void>;
  onFailure?: (evidence: KernelFailure) => void | Promise<void>;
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
      const current: KernelTurn = { ...turn, observations, steering };
      const step = await this.nextStep(current, stepNumber);
      await this.options.onStep?.(step, current);
      if (this.options.signal?.aborted) await this.abortStep(stepNumber);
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
        if (this.options.signal?.aborted) await this.abortStep(stepNumber);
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
          if (this.options.signal?.aborted) await this.abortStep(stepNumber);
          if (!observation.ok && this.tools.isReadOnly?.(call.name) !== true) {
            break;
          }
        }
      }
    }
    await this.failure("step-limit", maxSteps);
    throw new Error(`kernel exceeded ${maxSteps} steps without a final response`);
  }

  private async abortStep(step: number): Promise<never> {
    await this.failure("aborted", step);
    throw new Error("kernel execution was aborted");
  }
  private failure(
    kind: KernelFailure["kind"],
    step: number,
    tool: string | null = null,
    priorFailures = 0,
    error?: unknown,
  ) {
    const code = error instanceof Error ? ("code" in error ? error.code : error.name) : null;
    const evidence: KernelFailure = {
      kind,
      step,
      limit: this.options.maxSteps ?? 24,
      tool,
      priorFailures,
    };
    if (
      code === "ENOENT" ||
      code === "EACCES" ||
      code === "ETIMEDOUT" ||
      code === "ZodError" ||
      code === "PolicyViolationError" ||
      code === "CheckpointError" ||
      code === "HookError" ||
      code === "ModelError"
    )
      evidence.code = code;
    return this.options.onFailure?.(evidence);
  }

  private async nextStep(current: KernelTurn, index: number) {
    const { signal } = this.options;
    let phase: KernelFailure["kind"] = "before-step";
    try {
      if (signal?.aborted) throw new Error("kernel execution was aborted");
      const incoming = await this.options.onBeforeStep?.(current);
      if (incoming?.length) current.steering?.push(...incoming);
      if (signal?.aborted) throw new Error("kernel execution was aborted");
      phase = "model-error";
      const response = await this.model.next(current, signal);
      if (signal?.aborted) throw new Error("kernel execution was aborted");
      phase = "invalid-step";
      return kernelStepSchema.parse(response);
    } catch (error) {
      await this.failure(signal?.aborted ? "aborted" : phase, index, null, 0, error);
      throw error;
    }
  }

  private async executeOne(
    call: ToolRequest,
    turn: KernelTurn,
    stepIndex: number,
    consecutiveFailures: Map<string, number>,
    doomLoopThreshold: number,
  ): Promise<ToolObservation> {
    if (this.options.signal?.aborted) return this.abortStep(stepIndex);
    const callId = call.id || randomUUID();
    if (!this.tools.has(call.name)) {
      // An unregistered name is arbitrary model text.
      await this.failure("unavailable", stepIndex);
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
      await this.failure("repeat-blocked", stepIndex, call.name, priorFailures);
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
    let output: unknown;
    try {
      output = await this.tools.execute(call, turn);
    } catch (error) {
      consecutiveFailures.set(fingerprint, priorFailures + 1);
      await this.failure("tool-error", stepIndex, call.name, priorFailures, error);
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
    consecutiveFailures.delete(fingerprint);
    // Event persistence failure must not be misreported as a retryable tool failure.
    await this.options.onToolSuccess?.(call.name);
    return { callId, name: call.name, arguments: call.arguments, stepIndex, output, ok: true };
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
