import { randomUUID } from "node:crypto";
import type { ChatCompletionRequest, Session } from "@scrapyard/protocol";
import type { MultiAgentScheduler } from "../agents/multi-agent.js";
import { WorkflowConflictError } from "../errors.js";
import type { SkillRuntime } from "../skills/runtime.js";
import type { EventStore } from "../store/event-store.js";
import type { WorkflowEngine } from "../workflow/engine.js";

export type ChatGatewayResult = {
  id: string;
  session: Session;
  content: string;
};

export class OpenAiCompatibilityGateway {
  constructor(
    private readonly store: EventStore,
    private readonly workflow: WorkflowEngine,
    private readonly skills: SkillRuntime,
    private readonly multiAgent?: MultiAgentScheduler,
  ) {}

  async handle(request: ChatCompletionRequest, headerChatId?: string): Promise<ChatGatewayResult> {
    const repoId = repositoryFromModel(request.model);
    const content = latestUserContent(request.messages);
    const chatId = resolveChatId(request, repoId, headerChatId);
    const existing = this.store.getSessionByExternalChatId(chatId);
    if (existing && existing.repoId !== repoId) {
      throw new WorkflowConflictError(
        `chat_id is already bound to repository ${JSON.stringify(existing.repoId)}`,
      );
    }
    const session = existing ?? (await this.workflow.createSession(repoId, chatId));
    const response = await this.executeCommand(session.id, content);
    return {
      id: `chatcmpl-${randomUUID()}`,
      session: response.session,
      content: response.content,
    };
  }

  private async executeCommand(
    sessionId: string,
    content: string,
  ): Promise<{ session: Session; content: string }> {
    const trimmed = content.trim();
    if (trimmed === "/sessions") {
      const current = this.workflow.getSession(sessionId);
      const sessions = this.workflow
        .listSessions()
        .filter((candidate) => candidate.repoId === current.repoId)
        .slice(0, 20);
      return {
        session: current,
        content: details(
          `Sessions for ${current.repoId}`,
          sessions
            .map(
              (item) =>
                `- \`${item.id}\` [${item.workflowMode} / ${item.status}]${
                  item.id === sessionId ? " (current)" : ""
                }`,
            )
            .join("\n"),
        ),
      };
    }
    if (trimmed.startsWith("/plan")) {
      const objective = trimmed.replace(/^\/plan(?:\s+|$)/, "").trim();
      if (!objective) {
        throw new WorkflowConflictError("/plan requires an objective");
      }
      const plan = await this.workflow.generatePlan(sessionId, objective);
      return {
        session: this.workflow.getSession(sessionId),
        content: details(
          `PlanSpec waiting for approval (Session ${sessionId.slice(0, 8)})`,
          [
            `Session ID: \`${sessionId}\``,
            ...plan.tasks.map((task) => `- ${task.title}\n  Verify: ${task.verification}`),
          ].join("\n"),
        ),
      };
    }
    if (trimmed === "/approve") {
      const session = await this.workflow.resolveApproval(sessionId, true);
      return {
        session,
        content: `Plan approved. Session \`${session.id}\` is now in **ACT** mode.`,
      };
    }
    if (trimmed === "/act") {
      let session = this.workflow.getSession(sessionId);
      if (session.workflowMode === "PLAN" && session.status === "WAITING_APPROVAL") {
        session = await this.workflow.resolveApproval(sessionId, true);
      }
      if (!this.multiAgent) {
        return {
          session,
          content: `Session \`${session.id}\` is in **ACT** mode.`,
        };
      }
      const execution = await this.multiAgent.executeReadyTasks(sessionId);
      const updated = this.workflow.getSession(sessionId);
      const route = this.workflow.taskRoute(sessionId);
      return {
        session: updated,
        content: details(
          `ACT finished (${execution.completedTaskIds.length} completed, ${execution.blockedTaskIds.length} blocked)`,
          [`Session ID: \`${sessionId}\``, renderTaskRoute(route)].join("\n"),
        ),
      };
    }
    if (trimmed === "/reject") {
      const session = await this.workflow.resolveApproval(sessionId, false);
      return {
        session,
        content: `Plan rejected. Session \`${session.id}\` remains in **PLAN** mode.`,
      };
    }
    if (trimmed.startsWith("/rollback")) {
      const sha = trimmed.replace(/^\/rollback\s*/, "").trim();
      if (!sha) {
        throw new WorkflowConflictError("/rollback requires a checkpoint SHA");
      }
      const session = await this.workflow.restoreCheckpoint(sessionId, sha);
      return { session, content: `Restored checkpoint \`${sha}\` on session \`${session.id}\`.` };
    }
    if (trimmed === "/status") {
      const session = this.workflow.getSession(sessionId);
      const route = this.workflow.taskRoute(sessionId);
      return {
        session,
        content: details(
          `Session ${session.workflowMode} / ${session.status}`,
          [`Session ID: \`${session.id}\``, renderTaskRoute(route)].join("\n"),
        ),
      };
    }
    if (trimmed === "/skills") {
      const session = this.workflow.getSession(sessionId);
      const catalog = this.skills.catalog(session.worktreePath);
      return {
        session,
        content: details(
          "Installed Agent Skills",
          catalog
            .map((skill) => `- ${skill.source}/${skill.name}: ${skill.description}`)
            .join("\n"),
        ),
      };
    }
    if (trimmed.startsWith("/skill")) {
      const name = trimmed.replace(/^\/skill\s*/, "").trim();
      if (!name) {
        throw new WorkflowConflictError("/skill requires an installed skill name");
      }
      const current = this.workflow.getSession(sessionId);
      const skill = this.skills.activate(name, current.worktreePath);
      await this.workflow.steer(
        sessionId,
        `<activated-skill name="${skill.name}" source="${skill.source}">\n${skill.instructions}\n</activated-skill>`,
        "OPEN_WEBUI",
      );
      return {
        session: this.workflow.getSession(sessionId),
        content: details(`Activated skill: ${skill.source}/${skill.name}`, skill.description),
      };
    }
    if (trimmed === "/tasks") {
      const session = this.workflow.getSession(sessionId);
      return {
        session,
        content: details(
          "Task route",
          [
            `Session ID: \`${session.id}\``,
            renderTaskRoute(this.workflow.taskRoute(sessionId)),
          ].join("\n"),
        ),
      };
    }

    const session = this.workflow.getSession(sessionId);
    if (session.workflowMode === "PLAN" && !session.plan) {
      const plan = await this.workflow.generatePlan(sessionId, trimmed);
      return {
        session: this.workflow.getSession(sessionId),
        content: details("Draft PlanSpec", `Session ID: \`${session.id}\`\n\n${plan.summary}`),
      };
    }
    await this.workflow.steer(sessionId, trimmed, "OPEN_WEBUI");
    return {
      session: this.workflow.getSession(sessionId),
      content: `Steering message recorded for session \`${session.id}\`; active agents will consume it on the next turn.`,
    };
  }
}

function resolveChatId(
  request: ChatCompletionRequest,
  repoId: string,
  headerChatId?: string,
): string {
  if (request.chat_id) {
    return request.chat_id;
  }
  const metadataChatId = request.metadata?.chat_id;
  if (typeof metadataChatId === "string" && metadataChatId.trim()) {
    return metadataChatId.trim();
  }
  if (headerChatId?.trim()) {
    return headerChatId.trim();
  }
  if (request.user?.trim()) {
    return `user:${request.user.trim()}:${repoId}`;
  }
  return `ephemeral:${randomUUID()}`;
}

export function openAiCompletion(result: ChatGatewayResult): Record<string, unknown> {
  return {
    id: result.id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1_000),
    model: `scrapyard/${result.session.repoId} (remote)`,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: result.content },
        finish_reason: "stop",
      },
    ],
  };
}

export function openAiSse(result: ChatGatewayResult): string {
  const chunk = {
    id: result.id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1_000),
    model: `scrapyard/${result.session.repoId} (remote)`,
    choices: [
      {
        index: 0,
        delta: { role: "assistant", content: result.content },
        finish_reason: "stop",
      },
    ],
  };
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}

function repositoryFromModel(model: string): string {
  const match = model.match(/^scrapyard\/(.+) \(remote\)$/);
  if (!match?.[1]) {
    throw new WorkflowConflictError(
      "OpenAI model must be in the form scrapyard/<repo_id> (remote)",
    );
  }
  return match[1];
}

function latestUserContent(messages: ChatCompletionRequest["messages"]): string {
  const content = [...messages].reverse().find((message) => message.role === "user")?.content;
  if (!content) {
    throw new WorkflowConflictError("chat completion requires a user message");
  }
  return content;
}

function details(summary: string, body: string): string {
  return `<details><summary>${summary}</summary>\n\n${body}\n\n</details>`;
}

function renderTaskRoute(route: ReturnType<WorkflowEngine["taskRoute"]>): string {
  const steps = route.steps.map((step) => {
    const dependencies =
      step.dependencies.length > 0 ? ` (depends on ${step.dependencies.join(", ")})` : "";
    const assigned = step.assignedRunId ? ` [run ${step.assignedRunId.slice(0, 8)}]` : "";
    return `- [${step.status}] ${step.title}${assigned}${dependencies}\n  Verify: ${
      step.verification ?? "declared by the orchestrator"
    }`;
  });
  if (steps.length === 0) {
    return "No tasks are planned yet.";
  }
  return steps.join("\n");
}
