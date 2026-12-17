import { promises as fs } from "node:fs";
import path from "node:path";
import {
  type ExecutionProfile,
  type Harness2Options,
  harness2OptionsSchema,
} from "@scrapyard/protocol";
import { parse } from "yaml";

export type RuntimeManifestOverrides = {
  executionProfile?: ExecutionProfile;
  harness2?: Harness2Options;
  coderBestOfN?: number;
  maxRepairRounds?: number;
  explorerMaxParallel?: number;
  compactionTriggerRatio?: number;
};

/**
 * Reads evolved runtime tuning parameters from `scrapyard.manifest.yaml` inside
 * a session worktree so Meta-Harness proposals actually govern subsequent runs.
 */
export async function loadRuntimeManifestOverrides(
  worktreePath: string,
): Promise<RuntimeManifestOverrides> {
  const manifestPath = path.join(worktreePath, "scrapyard.manifest.yaml");
  let raw: string;
  try {
    if (!(await fs.lstat(manifestPath)).isFile())
      throw new Error("Expected a regular runtime manifest");
    raw = await fs.readFile(manifestPath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
    throw error;
  }
  const parsed: unknown = parse(raw);
  if (!isRecord(parsed)) {
    return {};
  }
  const overrides: RuntimeManifestOverrides = {};
  const meta = parsed.meta_harness;
  if (isRecord(meta) && meta.harness2 !== undefined)
    overrides.harness2 = harness2OptionsSchema.parse(meta.harness2);
  const routing = isRecord(parsed.routing) ? parsed.routing : null;
  if (routing) {
    if (
      routing.execution_profile === "adaptive" ||
      routing.execution_profile === "fast" ||
      routing.execution_profile === "thorough"
    ) {
      overrides.executionProfile = routing.execution_profile;
    }
    const coder = isRecord(routing.coder) ? routing.coder : null;
    if (coder) {
      const bestOfN = boundedInt(coder.best_of_n, 1, 8);
      if (bestOfN !== undefined) {
        overrides.coderBestOfN = bestOfN;
      }
      const maxRepairRounds = boundedInt(coder.max_repair_rounds, 0, 5);
      if (maxRepairRounds !== undefined) {
        overrides.maxRepairRounds = maxRepairRounds;
      }
    }
    const explorer = isRecord(routing.explorer) ? routing.explorer : null;
    if (explorer) {
      const maxParallel = boundedInt(explorer.max_parallel, 1, 8);
      if (maxParallel !== undefined) {
        overrides.explorerMaxParallel = maxParallel;
      }
    }
  }
  const cachePolicy = isRecord(parsed.kv_cache_policy) ? parsed.kv_cache_policy : null;
  if (cachePolicy && typeof cachePolicy.compaction_trigger_ratio === "number") {
    const ratio = cachePolicy.compaction_trigger_ratio;
    if (Number.isFinite(ratio) && ratio >= 0.3 && ratio <= 0.95) {
      overrides.compactionTriggerRatio = ratio;
    }
  }
  return overrides;
}

function boundedInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return undefined;
  }
  if (value < min || value > max) {
    return undefined;
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
