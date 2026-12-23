// SPDX-License-Identifier: Apache-2.0
import type { Settings } from "../config.js";
import { contextBudget } from "../context/budget.js";
import { localFetch } from "../local-network.js";
import { assertModelCatalog } from "./inference-catalog.js";
import { outputPolicy } from "./output-budget.js";
import { type ModelHarnessProfile, parseRoutes, routeConnection } from "./router.js";

// Resolve once per service start. The normal catalog check still runs before
// every inference. Only numeric capacity and status codes belong in diagnostics.
export async function resolveModelWindows(config: Settings) {
  const routes = parseRoutes(config.modelRoutesJson);
  const deadline = AbortSignal.timeout(3000);
  async function inspect(
    baseUrl: string,
    apiKey: string,
    model: string,
    profile?: ModelHarnessProfile,
  ) {
    let reported: number | undefined;
    let source: "native" | "configured" | "unavailable" = "configured";
    try {
      const response = await localFetch(baseUrl.replace(/\/$/, "") + "/models", {
        signal: deadline,
        headers: apiKey ? { authorization: "Bearer " + apiKey } : {},
      });
      reported = await assertModelCatalog(response, model);
      if (reported) source = "native";
    } catch {
      // Keep the gateway available to previously paired clients while a model
      // is offline. A failed catalog is never permission to run inference.
      source = "unavailable";
    }
    const requested = profile?.contextWindow ?? config.contextBudget?.contextWindow;
    const budget = contextBudget({
      ...config.contextBudget,
      contextWindow: reported ? Math.min(requested ?? reported, reported) : requested,
      reserveTokens: profile?.reserveTokens ?? config.contextBudget?.reserveTokens,
    });
    const policy = outputPolicy(config, {
      ...profile,
      contextWindow: budget.contextWindow,
      reserveTokens: budget.reserveTokens,
    });
    return {
      source,
      nativeWindow: reported ?? null,
      windowTokens: budget.contextWindow,
      reserveTokens: budget.reserveTokens,
      outputCeiling: policy ? Math.min(policy.max, policy.reserve) : null,
    };
  }
  const targets = Object.values(routes);
  const [main, results] = await Promise.all([
    inspect(config.modelBaseUrl, config.modelApiKey, config.modelName),
    Promise.all(
      targets.map((target) => {
        const { baseUrl, apiKey } = routeConnection(config, target);
        return inspect(baseUrl, apiKey, target.model, target.harnessProfile);
      }),
    ),
  ]);
  for (const [i, report] of results.entries()) {
    const target = targets[i];
    if (target)
      target.harnessProfile = { ...target.harnessProfile, contextWindow: report.windowTokens };
  }
  const settings: Settings = {
    ...config,
    contextBudget: { ...config.contextBudget, contextWindow: main.windowTokens },
    modelRoutesJson: JSON.stringify(routes),
  };
  return { settings, capacity: [main, ...results] };
}
