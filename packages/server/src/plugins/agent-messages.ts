// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import type { KernelTurn, ToolObservation } from "@scrapyard/kernel";
import {
  type AgentMessageCodecConfig,
  type AgentPluginRegistry,
  agentMessageCodecSchema,
} from "@scrapyard/plugins";
import type { AgentDefinition } from "@scrapyard/protocol";
import { encode } from "@toon-format/toon";
import { REPO_DEFAULT_PLUGINS_DIR } from "../config.js";

export interface AgentMessageCodec {
  readonly config: Readonly<AgentMessageCodecConfig>;
  readonly inputHint: string;
  handoff(
    agent: AgentDefinition,
    turn: KernelTurn,
  ): {
    task: string;
    projection: string | null;
    skip: number;
  };
  observation(value: ToolObservation): string;
  truncated(value: ToolObservation): boolean;
}

/** Select a built-in implementation by validated data. Never execute a
 * formatter or load a module supplied by a project, plugin or tool result. */
export function loadAgentMessages(registry: AgentPluginRegistry): AgentMessageCodec {
  const name = "scrapyard-toon";
  // Install the internal codec even when the operator selects only specific
  // external plugin directories. A broken declaration must fail explicitly.
  const plugin = registry.get(name) ?? registry.loadPath(path.join(REPO_DEFAULT_PLUGINS_DIR, name));
  const config = plugin.harnessExtension?.messageCodec;
  if (plugin.manifest.name !== name || !config) {
    throw new Error("scrapyard-toon requires a valid io.scrapyard.harness messageCodec");
  }
  return createToonCodec(config);
}

export function createToonCodec(
  options: AgentMessageCodecConfig = { kind: "toon", maxObservationChars: 8_000 },
): AgentMessageCodec {
  const config = Object.freeze(agentMessageCodecSchema.parse(options));
  // The kernel appends observations. Keep only the model-visible text for
  // this codec so compaction and repeated steps share an identical prefix.
  const observations = new WeakMap<ToolObservation, string>();
  const clipped = new WeakSet<ToolObservation>();
  return {
    config,
    inputHint: "TOON inputs use [N]{fields} for N rows in field order.",
    handoff(agent, turn) {
      const { midLoopProjection, midLoopProjectionCutoff, midLoopMemory, ...artifacts } =
        turn.artifacts;
      if (artifacts.taskTitle === turn.objective) delete artifacts.taskTitle;
      const task = encodeContext({
        agent: agent.name,
        role: agent.role,
        objective: turn.objective,
        artifacts,
      });
      if (midLoopProjection === undefined && midLoopProjectionCutoff === undefined)
        return { task, projection: null, skip: 0 };
      if (
        typeof midLoopProjection !== "string" ||
        !midLoopProjection ||
        typeof midLoopProjectionCutoff !== "number" ||
        !Number.isSafeInteger(midLoopProjectionCutoff) ||
        midLoopProjectionCutoff < 1 ||
        midLoopProjectionCutoff > turn.observations.length
      )
        throw new Error("Invalid agent context projection or observation count");
      // Keep the stable task prefix identical when the projection changes.
      const projection = encodeContext({
        workingStateProjection: midLoopProjection,
        compactedObservations: midLoopProjectionCutoff,
        ...(midLoopMemory ? { memory: midLoopMemory } : {}),
      });
      return { task, projection, skip: midLoopProjectionCutoff };
    },
    truncated(value) {
      this.observation(value);
      return clipped.has(value);
    },
    observation(value) {
      const prior = observations.get(value);
      if (prior !== undefined) return prior;
      const { ok, output, error } = value;
      const full = encodeContext({ ok, output, ...(error ? { error } : {}) });
      if (full.length > config.maxObservationChars) clipped.add(value);
      const text =
        full.length <= config.maxObservationChars
          ? full
          : excerpt(ok, full, config.maxObservationChars);
      observations.set(value, text);
      return text;
    },
  };
}

export function encodeContext(value: Record<string, unknown>): string {
  // Preserve JSON semantics for optional fields, arrays, toJSON and non-finite
  // numbers. Only the TOON string crosses the model context boundary.
  return encode(JSON.parse(JSON.stringify(value)));
}

// Cutting a table in half would leave a false row count. Send a complete
// document with two labelled excerpts, allowing for escaping and Unicode.
function excerpt(ok: boolean, full: string, limit: number): string {
  let budget = limit - 200;
  while (budget > 0) {
    const headLength = Math.floor((budget * 45) / 78);
    const head = full.slice(0, headLength).replace(/[\uD800-\uDBFF]$/, "");
    const tail = full.slice(headLength - budget).replace(/^[\uDC00-\uDFFF]/, "");
    const text = encode({
      ok,
      truncated: true,
      omittedChars: full.length - head.length - tail.length,
      head,
      tail,
    });
    if (text.length <= limit) return text;
    budget = Math.floor((budget * (limit - 200)) / text.length);
  }
  throw new Error("Cannot fit a TOON observation into the configured limit");
}
