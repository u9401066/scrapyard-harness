import type { AgentDefinition, ExecutionProfile } from "@scrapyard/protocol";

export type ToolBundleName =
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

const REFACTOR_PATTERN = /\b(rename|refactor|move|migrate|rewrite|codemod|extract|reorganize)\b/i;
const GIT_PATTERN = /\b(git|commit|blame|history|bisect|regression|branch|diff|changelog)\b/i;
const GITHUB_PATTERN = /\b(github|pull request|\bpr\b|issue\s*#?\d+|ci checks?)\b/i;
const GOALS_PATTERN = /\b(sub-?goal|goal mode|living goal|revise goal|acceptance criteria)\b/i;
const REASONING_PATTERN =
  /\b(root cause|debug|hypothesis|critique|race condition|deadlock|architecture|prove|derive|formula)\b/i;
const INTERACTIVE_SHELL_PATTERN =
  /\b(dev server|watch mode|interactive|pty|repl|tail -f|daemon)\b/i;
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
      const bundles = override.activatedBundles ?? deterministic.activatedBundles;
      return {
        toolNames: this.resolveToolNames(
          input.definition,
          bundles,
          input.githubEnabled,
          input.hasMcpServers,
        ),
        activatedBundles: bundles,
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

    const bundles: ToolBundleName[] = [];
    if (REFACTOR_PATTERN.test(corpus)) {
      bundles.push("refactor");
    }
    if (GIT_PATTERN.test(corpus)) {
      bundles.push("git-forensics");
    }
    if (input.githubEnabled && GITHUB_PATTERN.test(corpus)) {
      bundles.push("github");
    }
    if (GOALS_PATTERN.test(corpus)) {
      bundles.push("goals");
    }
    if (REASONING_PATTERN.test(corpus)) {
      bundles.push("reasoning");
    }
    if (INTERACTIVE_SHELL_PATTERN.test(corpus)) {
      bundles.push("interactive-shell");
    }
    if (
      input.hasMcpServers &&
      /\b(mcp|pubmed|nsforge|asset-aware|formula|derivation|citation|pdf|docx|pptx|zotero)\b/i.test(
        corpus,
      )
    ) {
      bundles.push("mcp");
    }

    const recommendedProfile: ExecutionProfile = THOROUGH_PATTERN.test(corpus)
      ? "thorough"
      : "adaptive";
    const toolNames = this.resolveToolNames(
      input.definition,
      bundles,
      input.githubEnabled,
      input.hasMcpServers,
    );
    return {
      toolNames,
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
