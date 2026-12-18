import type {
  ActivationIntent,
  ActivationTrace,
  AgentDefinition,
  ExecutionProfile,
} from "@scrapyard/protocol";
import { activationSignals, instructionProse, requestedWrite, signaled } from "./activation.js";

const minimal = new Set([
  "code_search.search",
  "filesystem.read_file",
  "filesystem.list_dir",
  "apply_patch",
]);
export function minimalTool(name: string) {
  return minimal.has(name);
}

export type ToolBundleName =
  | "rename"
  | "refactor"
  | "git-forensics"
  | "github"
  | "goals"
  | "reasoning"
  | "interactive-shell"
  | "mcp";

export type ToolRouteInput = {
  definition: AgentDefinition;
  objective: string;
  taskTitle: string;
  verification?: string | null;
  steering?: readonly string[];
  githubEnabled: boolean;
  hasMcpServers: boolean;
};

export type ToolRouteDecision = {
  toolNames: string[];
  activatedBundles: ToolBundleName[];
  signals: ActivationTrace["signals"];
  recommendedProfile: ExecutionProfile;
  reason: string;
};

export interface ReflexRouter {
  classify(
    input: ToolRouteInput,
    deterministic: ToolRouteDecision,
  ): Promise<Partial<Pick<ToolRouteDecision, "activatedBundles" | "recommendedProfile">> | null>;
}

/**
 * Core minimal coder toolset (7 tools) to preserve small-model attention and
 * KV-cache efficiency. Diagnostics and hygiene run automatically on apply_patch.
 */
const CODER_CORE_TOOLS = [
  "code_search.search",
  "code_search.read_symbol",
  "filesystem.read_file",
  "filesystem.list_dir",
  "apply_patch",
  "terminal.exec",
  "skills.activate",
] as const;

const EXPLORER_CORE_TOOLS = [
  "code_search.repo_map",
  "code_search.search",
  "code_search.symbol_nav",
  "code_search.read_symbol",
  "filesystem.read_file",
  "filesystem.list_dir",
  "lsp.call",
  "skills.activate",
] as const;

const VERIFIER_CORE_TOOLS = [
  "git.status",
  "git.diff",
  "filesystem.read_file",
  "lsp_check",
  "terminal.exec",
  "code_hygiene",
  "skills.activate",
] as const;

const BUNDLE_TOOLS: Record<ToolBundleName, readonly string[]> = {
  rename: ["lsp_refactor"],
  refactor: ["ast_rewrite", "lsp_refactor", "filesystem.move"],
  "git-forensics": [
    "git.status",
    "git.log",
    "git.show",
    "git.blame",
    "git.branch_diff",
    "git.commit",
  ],
  github: ["github.issue_read", "github.pr_checks", "github.pr_create"],
  goals: [
    "goals.inspect",
    "goals.propose_revision",
    "goals.propose_options",
    "goals.verify_subgoal",
  ],
  reasoning: ["reasoning.checkpoint", "reasoning.critique"],
  "interactive-shell": ["terminal.session"],
  mcp: ["mcp.search_tools", "mcp.call"],
};

const REFACTOR_PATTERN = /\b(refactor|move|migrate|rewrite|codemod|extract|reorganize)\b/i;
const RENAME = /(?<![.\w])rename\b(?!\s*\(|\.\w)|重新命名|更名|改名/gi;
const RESTRICT_RENAME =
  /(?:不要|請勿|禁止|不得|(?<![類識個])別|避免|無需|不必|不用|不需(?:要)?|僅解釋|只解釋|如何|怎麼|\b(?:do\s+not|don['’]t|never|without|avoid|explain|how\s+(?:to|do|can|would)))\s*[^,，。!！?？\n]{0,48}$/i;

// A test description can mention renames without asking the coder to perform
// one. Only inspect task instructions, ignoring quoted code and member calls.
function renameIntent(input: ToolRouteInput): "refactor" | "rename" | undefined {
  let requested: "refactor" | "rename" | undefined;
  for (const instruction of [input.objective, input.taskTitle, ...(input.steering ?? [])]) {
    const prose = instructionProse(instruction);
    for (const match of prose.matchAll(RENAME)) {
      if (RESTRICT_RENAME.test(prose.slice(0, match.index))) return undefined;
      // Preserve the existing English tool bundle. For a new Chinese intent
      // expose only the existing symbol refactoring tool.
      if (/^rename$/i.test(match[0])) requested = "refactor";
      else requested ??= "rename";
    }
  }
  return requested;
}
const signalsForBundle: Record<ToolBundleName, ActivationIntent> = {
  rename: "change",
  refactor: "change",
  "git-forensics": "git",
  github: "github",
  goals: "goals",
  reasoning: "debug",
  "interactive-shell": "terminal",
  mcp: "mcp",
};
const THOROUGH_PATTERN =
  /\b(architecture|security|auth|migration|multi-package|breaking change|concurrency|race condition)\b/i;

/**
 * Pre-loop progressive tool router. Selects a compact, immutable tool subset
 * BEFORE step 1 so the prompt prefix and KV-cache stay 100% stable across turns.
 */
export class ToolRouter {
  constructor(private readonly reflex?: ReflexRouter) {}

  async route(input: ToolRouteInput): Promise<ToolRouteDecision> {
    const deterministic = this.routeDeterministic(input);
    if (!this.reflex) {
      return deterministic;
    }
    try {
      const override = await this.reflex.classify(input, deterministic);
      if (!override) {
        return deterministic;
      }
      const bundles = (override.activatedBundles ?? deterministic.activatedBundles).filter(
        (b) =>
          !deterministic.signals.some((s) => s.negative && s.intent === signalsForBundle[b]) &&
          (b !== "github" || input.githubEnabled) &&
          (b !== "mcp" || input.hasMcpServers),
      );
      return {
        toolNames: this.resolveToolNames(
          input.definition,
          bundles,
          input.githubEnabled,
          input.hasMcpServers,
        ).filter((t) => requestedWrite(input, t)),
        activatedBundles: bundles,
        signals: deterministic.signals,
        recommendedProfile: override.recommendedProfile ?? deterministic.recommendedProfile,
        reason: `${deterministic.reason}; refined by out-of-context reflex router`,
      };
    } catch {
      return deterministic;
    }
  }

  routeDeterministic(input: ToolRouteInput): ToolRouteDecision {
    const corpus = [
      input.objective,
      input.taskTitle,
      input.verification ?? "",
      ...(input.steering ?? []),
    ].join("\n");

    const signals = activationSignals(input);
    const bundles: ToolBundleName[] = [];
    const rename = renameIntent(input);
    const prose = [input.objective, input.taskTitle, ...(input.steering ?? [])]
      .map(instructionProse)
      .join("\n");
    if (signaled(signals, "change")) {
      if (
        REFACTOR_PATTERN.test(prose) ||
        /重構|改寫|搬移|遷移/.test(prose) ||
        rename === "refactor"
      )
        bundles.push("refactor");
      else if (rename) bundles.push("rename");
    }
    if (signaled(signals, "git")) bundles.push("git-forensics");
    if (input.githubEnabled && signaled(signals, "github")) bundles.push("github");
    if (signaled(signals, "goals")) bundles.push("goals");
    if (signaled(signals, "debug")) bundles.push("reasoning");
    if (signaled(signals, "terminal")) bundles.push("interactive-shell");
    if (input.hasMcpServers && signaled(signals, "mcp")) bundles.push("mcp");

    const recommendedProfile: ExecutionProfile =
      THOROUGH_PATTERN.test(corpus) ||
      (signaled(signals, "debug") && /架構設計|競態|死鎖/.test(prose))
        ? "thorough"
        : "adaptive";
    const toolNames = this.resolveToolNames(
      input.definition,
      bundles,
      input.githubEnabled,
      input.hasMcpServers,
    );
    return {
      toolNames: toolNames.filter((t) => requestedWrite(input, t)),
      signals,
      activatedBundles: bundles,
      recommendedProfile,
      reason:
        bundles.length > 0
          ? `activated capability bundles: ${bundles.join(", ")}`
          : "core minimal toolset (progressive disclosure)",
    };
  }

  private resolveToolNames(
    definition: AgentDefinition,
    bundles: readonly ToolBundleName[],
    githubEnabled: boolean,
    hasMcpServers: boolean,
  ): string[] {
    const allowed = new Set(definition.toolNames);
    if (allowed.size === 0) {
      return [];
    }
    const base =
      definition.role === "coder"
        ? CODER_CORE_TOOLS
        : definition.role === "explorer"
          ? EXPLORER_CORE_TOOLS
          : definition.role === "verifier"
            ? VERIFIER_CORE_TOOLS
            : definition.toolNames;

    const selected = new Set<string>();
    for (const tool of base) {
      if (allowed.has(tool)) {
        selected.add(tool);
      }
    }
    for (const bundle of bundles) {
      if (bundle === "github" && !githubEnabled) {
        continue;
      }
      if (bundle === "mcp" && !hasMcpServers) {
        continue;
      }
      for (const tool of BUNDLE_TOOLS[bundle]) {
        if (allowed.has(tool)) {
          selected.add(tool);
        }
      }
    }
    // Preserve any custom project-defined tools outside the built-in bundles.
    const allKnownBuiltins = new Set<string>([
      ...CODER_CORE_TOOLS,
      ...EXPLORER_CORE_TOOLS,
      ...VERIFIER_CORE_TOOLS,
      "code_search.repo_map",
      "code_search.symbol_nav",
      "lsp_check",
      "code_hygiene",
      ...Object.values(BUNDLE_TOOLS).flat(),
    ]);
    for (const tool of definition.toolNames) {
      if (!allKnownBuiltins.has(tool)) {
        selected.add(tool);
      }
    }
    return [...selected];
  }
}
