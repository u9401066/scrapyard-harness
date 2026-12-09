import type { ToolScope } from "@scrapyard/plugins";
import type {
  CommandResult,
  GithubIssueReadInput,
  GithubPrChecksInput,
  GithubPrCreateInput,
} from "@scrapyard/protocol";
import type { GitWorktreeBackend } from "../backends/git-worktree.js";
import { PolicyViolationError, WorkflowConflictError } from "../errors.js";
import type { GitWorkflowService } from "../git-workflow/service.js";
import type { EventStore } from "../store/event-store.js";

export type GhCommandRunner = (cwd: string, argv: string[]) => Promise<CommandResult>;

export class GithubCollaborationService {
  private readonly runGh: GhCommandRunner;

  constructor(
    private readonly store: EventStore,
    private readonly backend: GitWorktreeBackend,
    private readonly gitWorkflow: GitWorkflowService,
    private readonly enabled: boolean,
    runner?: GhCommandRunner,
  ) {
    this.runGh =
      runner ?? ((cwd, argv) => this.backend.runCommand(cwd, argv, { timeoutSeconds: 60 }));
  }

  approvePush(sessionId: string, approved: boolean, targetBranch?: string): { approved: boolean } {
    const session = this.store.getSession(sessionId);
    if (session.workflowMode !== "ACT") {
      throw new WorkflowConflictError("PR push approval requires an ACT session");
    }
    this.store.appendEvent(
      session.id,
      this.store.getOrchestratorRunId(session.id),
      "PR_PUSH_APPROVED",
      {
        approved,
        ...(targetBranch ? { targetBranch } : {}),
      },
      { sourceClient: "VSCODE" },
    );
    return { approved };
  }

  async readIssue(scope: ToolScope, input: GithubIssueReadInput): Promise<unknown> {
    this.requireEnabled();
    const worktreePath = this.worktree(scope);
    const result = await this.runGh(worktreePath, [
      "gh",
      "issue",
      "view",
      String(input.number),
      "--repo",
      input.repo,
      "--json",
      "number,title,body,state,labels,comments,url",
    ]);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr || `gh issue view #${input.number} failed`);
    }
    return parseBoundedJson(result.stdout);
  }

  async prChecks(scope: ToolScope, input: GithubPrChecksInput): Promise<unknown> {
    this.requireEnabled();
    const worktreePath = this.worktree(scope);
    const result = await this.runGh(worktreePath, [
      "gh",
      "pr",
      "view",
      String(input.number),
      "--repo",
      input.repo,
      "--json",
      "number,title,state,mergeable,statusCheckRollup,reviews,comments,url",
    ]);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr || `gh pr view #${input.number} failed`);
    }
    return parseBoundedJson(result.stdout);
  }

  async createPullRequest(
    scope: ToolScope,
    input: GithubPrCreateInput,
  ): Promise<{ url: string; branchName: string; commitSha: string }> {
    this.requireEnabled();
    const session = this.store.getSession(scope.sessionId);
    if (session.workflowMode !== "ACT") {
      throw new PolicyViolationError("github.pr_create requires ACT mode");
    }
    if (!this.hasPushApproval(session.id)) {
      throw new PolicyViolationError(
        "github.pr_create requires explicit user push approval (POST /v1/sessions/:id/github/approve-push)",
      );
    }
    const headBranch = input.head ?? `scrapyard/pr-${session.id.slice(0, 8)}`;
    if (["main", "master", input.base].includes(headBranch)) {
      throw new PolicyViolationError(
        `refusing to push PR head directly to protected/base branch ${JSON.stringify(headBranch)}`,
      );
    }
    const landed = await this.gitWorkflow.landSession(session.id, {
      branchName: headBranch,
      commitMessage: input.title,
    });
    const pushed = await this.runGh(session.repoPath, [
      "git",
      "push",
      "-u",
      "origin",
      landed.branchName,
    ]);
    if (pushed.exitCode !== 0) {
      throw new Error(pushed.stderr || `git push origin ${landed.branchName} failed`);
    }
    const body = input.body ?? this.composeEvidenceBody(session.id, landed.commitSha);
    const argv = [
      "gh",
      "pr",
      "create",
      "--repo",
      input.repo,
      "--base",
      input.base,
      "--head",
      landed.branchName,
      "--title",
      input.title,
      "--body",
      body,
      ...(input.draft ? ["--draft"] : []),
    ];
    const created = await this.runGh(session.repoPath, argv);
    if (created.exitCode !== 0) {
      throw new Error(created.stderr || "gh pr create failed");
    }
    const url = created.stdout.trim().split("\n").at(-1)?.trim() ?? "";
    this.store.appendEvent(session.id, scope.agentRunId, "PR_CREATED", {
      repo: input.repo,
      base: input.base,
      branchName: landed.branchName,
      commitSha: landed.commitSha,
      url,
      draft: input.draft,
    });
    return {
      url,
      branchName: landed.branchName,
      commitSha: landed.commitSha,
    };
  }

  private hasPushApproval(sessionId: string): boolean {
    const approvals = this.store
      .listEvents(sessionId, 0, 1_000)
      .filter((event) => event.eventType === "PR_PUSH_APPROVED");
    const latest = approvals.at(-1);
    return latest?.payload.approved === true;
  }

  private composeEvidenceBody(sessionId: string, commitSha: string): string {
    const session = this.store.getSession(sessionId);
    const tasks = this.store.listTasks(sessionId);
    const lines = [
      "## Summary",
      session.plan?.summary ?? "Automated verified change produced by scrapyard-harness.",
      "",
      "## Verification Evidence",
      `- Session: \`${session.id}\``,
      `- Commit: \`${commitSha}\``,
      ...tasks.map((task) => `- [${task.status}] ${task.title}`),
    ];
    return lines.join("\n");
  }

  private requireEnabled(): void {
    if (!this.enabled) {
      throw new PolicyViolationError(
        "GitHub collaboration plugin is disabled by network policy (set SCRAPYARD_GITHUB_ENABLED=true to enable)",
      );
    }
  }

  private worktree(scope: ToolScope): string {
    const run = this.store.getAgentRun(scope.agentRunId);
    return run.worktreePath ?? this.store.getSession(scope.sessionId).worktreePath;
  }
}

function parseBoundedJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {};
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return { raw: trimmed.slice(0, 8_000) };
  }
}
