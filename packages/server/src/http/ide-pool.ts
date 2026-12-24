// SPDX-License-Identifier: Apache-2.0
import {
  type IdeLanguage,
  type IdeNode,
  type IdeProfile,
  type IdeTool,
  ideLanguageForFile,
  ideLanguageSchema,
} from "@scrapyard/protocol";
import { z } from "zod";

export type NodeMethod =
  "node.ide_query" | "node.lsp_refactor" | "node.apply_patch" | "node.exec_sandbox";
export type NodeDemand = {
  tool: IdeTool;
  language?: IdeLanguage | undefined;
  target?: string | undefined;
  legacy: boolean;
};

export function demandFor(
  method: NodeMethod,
  params: Record<string, unknown>,
  target?: string,
): NodeDemand {
  const tool: IdeTool =
    method === "node.apply_patch"
      ? "patch"
      : method === "node.exec_sandbox"
        ? "command"
        : method === "node.lsp_refactor"
          ? "refactor"
          : (params.operation ?? params.method) === "getDiagnostics"
            ? "diagnostics"
            : "navigation";
  const file =
    method === "node.ide_query"
      ? params.uri
      : method === "node.lsp_refactor"
        ? params.filePath
        : undefined;
  const inferred = typeof file === "string" ? ideLanguageForFile(file) : undefined;
  const language =
    params.language === undefined ? inferred : ideLanguageSchema.parse(params.language);
  if (inferred && inferred !== language) throw new Error("Conflicting IDE language");
  return { tool, target, language, legacy: target === undefined && params.language === undefined };
}

type Candidate = {
  key: string;
  profile: IdeProfile | null;
  active: IdeTool | null;
  last?: IdeNode["last"];
  latencyMs: number | null;
};

export function matches(node: Candidate, demand: NodeDemand) {
  if (demand.target !== undefined && node.key !== demand.target) return false;
  if (!node.profile) return demand.legacy && demand.target === undefined;
  return (
    node.profile.tools.includes(demand.tool) &&
    (demand.language === undefined || node.profile.languages.includes(demand.language))
  );
}

// Selection is synchronous. Keep insertion order on ties and never treat a busy node as a queue.
export function chooseNode<T extends Candidate>(nodes: T[], demand: NodeDemand): T {
  const profiled = nodes.some((node) => node.profile !== null);
  let best: T | undefined;
  for (const node of nodes) {
    // A timeout says nothing about whether the remote operation is still running.
    if (
      (profiled && !node.profile) ||
      node.active ||
      node.last?.outcome === "unknown" ||
      !matches(node, demand)
    )
      continue;
    if (!best || (node.latencyMs ?? Infinity) < (best.latencyMs ?? Infinity)) best = node;
  }
  if (!best) throw new Error("No idle VS Code node matches this request");
  return best;
}

export function projectNode(
  node: Candidate & {
    location: IdeNode["location"] | null;
    last: IdeNode["last"];
  },
): IdeNode | undefined {
  if (!node.location || !node.profile) return;
  return {
    key: node.key,
    location: node.location,
    tools: [...node.profile.tools],
    languages: [...node.profile.languages],
    latencyMs: node.latencyMs,
    active: node.active,
    last: node.last ? { ...node.last } : null,
  };
}

// Strip arbitrary diagnostic payloads at this boundary, even when the caller only asks for counts.
const diagnosticResult = z.object({
  operation: z.literal("getDiagnostics"),
  diagnostics: z.array(
    z.object({
      uri: z.string().min(1),
      diagnostics: z.array(z.object({ severity: z.number().int().min(0).max(3) })),
    }),
  ),
});

export function diagnosticCounts(value: unknown) {
  const parsed = diagnosticResult.safeParse(value);
  if (!parsed.success) throw new Error("Invalid IDE diagnostics");
  const files = new Set<string>();
  let errors = 0,
    warnings = 0;
  for (const file of parsed.data.diagnostics) {
    if (files.has(file.uri)) throw new Error("Duplicate IDE diagnostics");
    files.add(file.uri);
    for (const item of file.diagnostics) {
      if (item.severity === 0) errors++;
      if (item.severity === 1) warnings++;
    }
  }
  return { files: files.size, errors, warnings };
}
