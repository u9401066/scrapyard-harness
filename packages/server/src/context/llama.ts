import type { AgentRole } from "@scrapyard/protocol";
import { z } from "zod";
import { localFetch } from "../local-network.js";

const slotSchema = z
  .object({
    id: z.number().int().optional(),
    n_ctx: z.number().int().optional(),
    n_past: z.number().int().optional(),
    cache_tokens: z.number().int().nonnegative().optional(),
    is_processing: z.boolean().optional(),
  })
  .passthrough();

export type LlamaSlotHealth = {
  slotId: number;
  nPast: number | null;
  cacheTokens: number | null;
  contextSize: number | null;
  isProcessing: boolean;
};

export interface ILlamaContextEngine {
  assignSlot(role: AgentRole, runId?: string): number;
  requestFields(
    role: AgentRole,
    runId?: string,
  ): {
    id_slot: number;
    cache_prompt: true;
  };
  inspectSlotHealth(slotId: number): Promise<LlamaSlotHealth>;
}

export class LlamaContextEngine implements ILlamaContextEngine {
  private readonly runSlots = new Map<string, number>();
  private subagentCursor = 0;

  constructor(
    private readonly endpoint: string,
    private readonly orchestratorSlot = 0,
    private readonly subagentSlots: readonly number[] = [1, 2, 3],
  ) {
    if (subagentSlots.length === 0) {
      throw new Error("at least one llama.cpp subagent slot is required");
    }
  }

  assignSlot(role: AgentRole, runId?: string): number {
    if (role === "orchestrator") {
      return this.orchestratorSlot;
    }
    if (runId) {
      const existing = this.runSlots.get(runId);
      if (existing !== undefined) {
        return existing;
      }
    }
    const cursor = this.subagentCursor;
    const slot = this.subagentSlots[cursor % this.subagentSlots.length] as number;
    this.subagentCursor += 1;
    if (runId) {
      this.runSlots.set(runId, slot);
      if (this.runSlots.size > 10_000) {
        const oldest = this.runSlots.keys().next().value;
        if (typeof oldest === "string") {
          this.runSlots.delete(oldest);
        }
      }
    }
    return slot;
  }

  requestFields(role: AgentRole, runId?: string) {
    return {
      id_slot: this.assignSlot(role, runId),
      cache_prompt: true as const,
    };
  }

  releaseRun(runId: string): void {
    this.runSlots.delete(runId);
  }

  async inspectSlotHealth(slotId: number): Promise<LlamaSlotHealth> {
    const response = await localFetch(`${this.endpoint.replace(/\/$/, "")}/slots`, {
      method: "GET",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`llama-server /slots failed with HTTP ${response.status}`);
    }
    const slots = z.array(slotSchema).parse(await response.json());
    const slot = slots.find((candidate) =>
      candidate.id === undefined ? slots.indexOf(candidate) === slotId : candidate.id === slotId,
    );
    if (!slot) {
      throw new Error(`llama-server slot ${slotId} was not found`);
    }
    return {
      slotId,
      nPast: slot.n_past ?? null,
      cacheTokens: slot.cache_tokens ?? null,
      contextSize: slot.n_ctx ?? null,
      isProcessing: slot.is_processing ?? false,
    };
  }
}
