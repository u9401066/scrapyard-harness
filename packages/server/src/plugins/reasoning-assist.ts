import type { DshPlugin, PluginBus } from "@scrapyard/plugins";
import { reasoningCheckpointInputSchema, reasoningCritiqueInputSchema } from "@scrapyard/protocol";
import { z } from "zod";
import type { ReasoningAssistService } from "../reasoning/service.js";

export function registerReasoningAssistPlugin(
  bus: PluginBus,
  service: ReasoningAssistService,
): void {
  bus.register({
    name: "scrapyard.reasoning",
    version: "0.8.0",
    tools: [
      {
        name: "reasoning.checkpoint",
        implementation: "scrapyard.reasoning.checkpoint",
        group: "search",
        description:
          "Record a compact structured hypothesis checkpoint (hypothesis, evidence, assumptions, nextCheck) durable across context compactions",
        readOnly: true,
        roles: ["explorer", "coder", "verifier"],
        inputSchema: z.toJSONSchema(reasoningCheckpointInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) =>
          service.checkpoint(scope, reasoningCheckpointInputSchema.parse(arguments_)),
      },
      {
        name: "reasoning.critique",
        implementation: "scrapyard.reasoning.critique",
        group: "search",
        description:
          "Run deterministic and optional external sentinel critique on a proposed plan or fix before editing files",
        readOnly: true,
        roles: ["explorer", "coder", "verifier"],
        inputSchema: z.toJSONSchema(reasoningCritiqueInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope) =>
          service.critique(scope, reasoningCritiqueInputSchema.parse(arguments_)),
      },
    ],
  } satisfies DshPlugin);
}
