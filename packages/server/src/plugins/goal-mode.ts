import type { DshPlugin, PluginBus } from "@scrapyard/plugins";
import {
  goalInspectInputSchema,
  goalProposeRevisionInputSchema,
  goalVerifyInputSchema,
  proposeGoalOptionsInputSchema,
} from "@scrapyard/protocol";
import { z } from "zod";
import type { LivingGoalService } from "../goals/service.js";

export function registerGoalModePlugin(bus: PluginBus, service: LivingGoalService): void {
  bus.register({
    name: "scrapyard.goals",
    version: "0.10.1",
    tools: [
      {
        name: "goals.inspect",
        implementation: "scrapyard.goals.inspect",
        group: "search",
        description:
          "Read the session's living multi-goal specification (active, verified, blocked, and revision lineage)",
        readOnly: true,
        inputSchema: z.toJSONSchema(goalInspectInputSchema) as Record<string, unknown>,
        execute: async (arguments_, scope) =>
          service.inspect(scope, goalInspectInputSchema.parse(arguments_)),
      },
      {
        name: "goals.propose_revision",
        implementation: "scrapyard.goals.propose_revision",
        group: "search",
        description:
          "Propose a living goal revision (add prerequisite, refine acceptance criteria, or supersede stale goal with approval)",
        readOnly: false,
        roles: ["explorer", "coder", "verifier"],
        inputSchema: z.toJSONSchema(goalProposeRevisionInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope) =>
          service.proposeAgentRevision(scope, goalProposeRevisionInputSchema.parse(arguments_)),
      },
      {
        name: "goals.propose_options",
        implementation: "scrapyard.goals.propose_options",
        group: "search",
        description:
          "Present structured goal option groups (single/multi-choice with recommended defaults and custom fine-tuning) for batch user calibration; only unambiguous recommendations can apply at the deadline, subject to the unchanged plan and human approval gates",
        readOnly: false,
        roles: ["explorer", "coder", "verifier"],
        inputSchema: z.toJSONSchema(proposeGoalOptionsInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope) =>
          service.proposeOptionSet(
            scope.sessionId,
            scope.agentRunId,
            scope.role === "explorer" || scope.role === "coder" || scope.role === "verifier"
              ? scope.role
              : "coder",
            proposeGoalOptionsInputSchema.parse(arguments_),
          ),
      },
      {
        name: "goals.verify_subgoal",
        implementation: "scrapyard.goals.verify_subgoal",
        group: "search",
        description:
          "Run independent specialist verifier agents in parallel against active sub-goals",
        readOnly: true,
        roles: ["coder", "verifier"],
        inputSchema: z.toJSONSchema(goalVerifyInputSchema) as Record<string, unknown>,
        execute: (arguments_, scope) =>
          service.verifySubGoals(scope.sessionId, goalVerifyInputSchema.parse(arguments_)),
      },
    ],
  } satisfies DshPlugin);
}
