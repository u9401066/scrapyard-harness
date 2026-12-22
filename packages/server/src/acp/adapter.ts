import { createHash, randomUUID } from "node:crypto";
import { posix, win32 } from "node:path";
import {
  HARNESS_VERSION,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type Session,
  sessionMessageRequestSchema,
} from "@scrapyard/protocol";
import type { AcpNotification, AcpUpdate } from "@scrapyard/protocol/acp";
import { z } from "zod";
import { VisibleInputIndex } from "../context/input-refinement.js";
import type { OpenAiCompatibilityGateway } from "../http/openai-gateway.js";
import { taskCenter } from "../http/task-center.js";
import type { Services } from "../services.js";
import { chatReplyText } from "../store/event-store.js";

const metadata = z.record(z.string(), z.unknown()).optional();
const open = z.strictObject({
  cwd: z
    .string()
    .min(1)
    .max(4096)
    .refine((p) => !p.includes("\0") && (posix.isAbsolute(p) || win32.isAbsolute(p))),
  mcpServers: z.array(z.never()).max(0),
  _meta: metadata,
});
const load = open.extend({ sessionId: z.string().uuid() });
const prompt = z.strictObject({
  sessionId: z.string().uuid(),
  prompt: z
    .array(
      z.strictObject({
        type: z.literal("text"),
        text: z.string(),
        annotations: metadata,
        _meta: metadata,
      }),
    )
    .min(1)
    .max(64),
  _meta: metadata,
});
class Rejected extends Error {
  constructor(
    message: string,
    readonly code = -32602,
  ) {
    super(message);
  }
}

const clientKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const background = z.strictObject({
  kind: z.enum(["skill", "handoff", "catchUp", "mention", "instruction", "automation"]),
  sourceId: clientKey,
});

// The transport may annotate generated context. Unmarked text, including
// deliberate repetitions, is always preserved. Metadata never grants authority.
function promptContent(blocks: z.infer<typeof prompt>["prompt"]) {
  const seen = new VisibleInputIndex();
  const text: string[] = [];
  let hasUser = false;
  let hasContext = false;
  for (const block of blocks) {
    const source = background.optional().parse(block._meta?.scrapyardContext);
    if (source) {
      hasContext = true;
      const first = seen.first(source.kind, source.sourceId, block.text);
      if (first !== undefined) {
        if (first !== block.text) throw new Rejected("Conflicting ACP context source.");
        continue;
      }
    } else if (block.text.trim()) {
      hasUser = true;
    }
    text.push(block.text);
  }
  if (
    !hasUser ||
    (hasContext && text.some((part) => /^(?:\/|#(?:run|status|project)\b)/.test(part.trimStart())))
  )
    throw new Rejected("Send commands separately from context and include a user message.");
  return sessionMessageRequestSchema.shape.content.parse(text.join("\n"));
}

type Turn = { abort: AbortController; startedRun: boolean };
export class AcpAdapter {
  private initialized = false;
  private readonly bound = new Map<string, string>();
  private readonly turns = new Map<string, Turn>();
  constructor(
    private readonly services: Services,
    private readonly gateway: OpenAiCompatibilityGateway,
    private readonly grant: { owner: string; repoId: string | null },
    private readonly emit: (notification: AcpNotification) => void,
    private readonly busy: Set<string>,
    private readonly authorized: () => boolean,
  ) {}

  async handle(request: JsonRpcRequest): Promise<JsonRpcResponse> {
    const { id, method, params } = request;
    try {
      const result = await this.dispatch(method, params);
      return { jsonrpc: "2.0", id, result };
    } catch (error) {
      const failure =
        error instanceof Rejected
          ? error
          : error instanceof z.ZodError
            ? new Rejected(
                "Invalid parameters. Use an absolute cwd, no MCP servers and text blocks only.",
              )
            : new Rejected(
                "Harness request failed. Check the conversation in Web or VS Code.",
                -32603,
              );
      return { jsonrpc: "2.0", id, error: { code: failure.code, message: failure.message } };
    }
  }

  cancel(id: string) {
    const turn = this.turns.get(id);
    if (!turn || turn.abort.signal.aborted) return;
    turn.abort.abort();
    if (turn.startedRun) this.services.multiAgent.cancel(id);
  }

  private update(sessionId: string, update: AcpUpdate) {
    this.emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
  }

  private message(id: string, text: string, user = false) {
    this.update(id, {
      sessionUpdate: user ? "user_message_chunk" : "agent_message_chunk",
      content: { type: "text", text },
    });
  }

  private progress(id: string) {
    const tasks = this.services.store.listTasks(id);
    if (!tasks.length) return;
    this.update(id, {
      sessionUpdate: "plan",
      entries: tasks.map((task) => ({
        content: (task.status === "BLOCKED" ? "[受阻] " : "") + task.title,
        priority: "medium",
        status:
          task.status === "DONE"
            ? "completed"
            : task.status === "IN_PROGRESS"
              ? "in_progress"
              : "pending",
      })),
    });
  }

  private check(id: string, prefix = this.bound.get(id)) {
    const denied = new Rejected("Conversation unavailable for this device and workspace.", -32002);
    if (!prefix) throw denied;
    let session: Session;
    try {
      session = this.services.store.getConversation(id);
    } catch {
      throw denied;
    }
    if (
      !session.externalChatId?.startsWith(prefix) ||
      session.archived ||
      (session.executionMode !== "CHAT_ONLY" && session.repoId !== this.grant.repoId)
    )
      throw denied;
    return session;
  }

  private async dispatch(method: string, params: Record<string, unknown>) {
    if (method === "initialize") {
      if (this.initialized || params.protocolVersion !== 1)
        throw new Rejected("Expected ACP v1 initialization once.");
      this.initialized = true;
      return {
        protocolVersion: 1,
        agentInfo: { name: "scrapyard-harness", version: HARNESS_VERSION },
        authMethods: [],
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: {},
          mcpCapabilities: { http: false, sse: false },
        },
      };
    }
    if (!this.initialized) throw new Rejected("Initialize first.", -32000);
    if (method === "session/new" || method === "session/load") {
      const args = method === "session/new" ? open.parse(params) : load.parse(params);
      // A client path is only an opaque namespace. It never selects a server path.
      const prefix =
        "acp:" +
        createHash("sha256")
          .update(JSON.stringify([this.grant.owner, args.cwd]))
          .digest("hex") +
        ":";
      if (!("sessionId" in args)) {
        const session = await this.services.engine.createSession(undefined, prefix + randomUUID());
        this.bound.set(session.id, prefix);
        return { sessionId: session.id };
      }
      const id = String(args.sessionId);
      this.check(id, prefix);
      this.bound.set(id, prefix);
      let after = 0;
      for (;;) {
        const page = this.services.store.sessionMessages(id, undefined, after);
        for (const event of page.messages) {
          const { content, role, failed } = event.payload;
          if (typeof content === "string")
            this.message(id, failed ? "這一輪未完成。" : content, role === "user");
          after = event.seq;
        }
        if (!page.more) break;
      }
      this.progress(id);
      return {};
    }
    if (method === "session/cancel") {
      this.cancel(z.string().uuid().parse(params.sessionId));
      return {};
    }
    if (method !== "session/prompt") throw new Rejected("Unsupported ACP method.", -32601);
    const input = prompt.parse(params);
    const id = input.sessionId;
    const content = promptContent(input.prompt);
    const key = clientKey.optional().parse(input._meta?.clientMessageId);
    const session = this.check(id);
    if (this.busy.has(id)) throw new Rejected("A prompt is already running.", -32000);
    if (content.startsWith("/"))
      throw new Rejected("Slash commands and approvals are disabled. Use Web or VS Code.");
    const project = /^#project\s+([\s\S]+)$/.exec(content);
    if (content.startsWith("#project") && (!project || !this.grant.repoId))
      throw new Rejected("Use #project followed by an objective with a project-enabled grant.");
    // JSON-RPC ids are connection-local. A supplied client identity survives
    // reconnects and promotion; its ACP namespace cannot collide with Web UUIDs.
    const messageId = key
      ? "acp:" +
        createHash("sha256")
          .update(JSON.stringify([this.grant.owner, id, key]))
          .digest("hex")
      : randomUUID();
    if (key) {
      const previous = this.services.store.findChatTurn(id, messageId);
      if (previous.length) {
        const [user, answer] = previous;
        if (
          user?.sourceClient !== "ACP" ||
          user.payload.role !== "user" ||
          user.payload.content !== content
        )
          throw new Rejected("Message ID already used for different content.");
        if (
          previous.length !== 2 ||
          answer?.payload.role !== "assistant" ||
          answer.payload.failed ||
          typeof answer.payload.content !== "string"
        )
          throw new Rejected("Turn incomplete or failed. Review before sending a new ID.", -32000);
        this.message(id, chatReplyText(answer.payload.content));
        return { stopReason: "end_turn" };
      }
    }
    const turn = { abort: new AbortController(), startedRun: false };
    this.turns.set(id, turn);
    this.busy.add(id);
    const { signal } = turn.abort;
    const unsubscribe = this.services.store.subscribe(id, (e) => {
      if (
        !signal.aborted &&
        /^(TASK_UPDATED|TASK_CLAIMED|PLAN_CREATED|COMPLETED)$/.test(e.eventType)
      )
        this.progress(id);
    });
    try {
      const answer =
        session.executionMode === "CHAT_ONLY" &&
        !project &&
        content !== "#status" &&
        content !== "#run"
          ? (await this.gateway.sessionChat(id, content, "ACP", messageId, undefined, signal))
              .content
          : await this.projectTurn(id, content, project?.[1]?.trim(), turn, messageId);
      if (!signal.aborted) {
        this.progress(id);
        this.message(id, answer);
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      unsubscribe();
      this.turns.delete(id);
      this.busy.delete(id);
    }
    return { stopReason: signal.aborted ? "cancelled" : "end_turn" };
  }

  private async projectTurn(
    id: string,
    content: string,
    objective: string | undefined,
    turn: Turn,
    messageId: string,
  ) {
    const { engine, store, multiAgent } = this.services;
    const { signal } = turn.abort;
    const run = store.getOrchestratorRunId(id);
    const session = this.check(id);
    const goal = objective ?? content;
    const planning = content !== "#status" && content !== "#run" && session.workflowMode === "PLAN";
    if (planning && goal.length > 4000) throw new Rejected("Objective exceeds 4000 characters.");
    if (
      content === "#run" &&
      (session.workflowMode !== "ACT" ||
        session.status !== "RUNNING" ||
        multiAgent.isExecuting(id) ||
        !store.nextReadyTaskId(id) ||
        this.services.controls.isPaused(id))
    )
      throw new Rejected("Only an approved, idle ACT plan can run. Review it in Web or VS Code.");
    if (objective && session.executionMode === "CHAT_ONLY" && this.grant.repoId) {
      await engine.attachRepository(id, this.grant.repoId);
    }
    signal.throwIfAborted();
    if (!this.authorized()) throw new Rejected("Device no longer authorized.");
    this.check(id);
    // Another connection may have submitted the same turn while the
    // repository was being attached. Reserve before planning or executing.
    if (store.beginChatTurn(id, run, "ACP", { content, messageId }).previous)
      throw new Rejected("Turn already submitted. Reload to view its result.", -32000);
    try {
      let answer: string;
      if (content === "#run") {
        turn.startedRun = true;
        const result = await multiAgent.executeReadyTasks(id);
        answer =
          "完成 " +
          result.completedTaskIds.length +
          " 項，受阻 " +
          result.blockedTaskIds.length +
          " 項。\n" +
          this.status(id);
      } else if (planning) {
        const { plan } = await engine.planForReview(id, goal, signal);
        answer = [
          plan.summary,
          ...plan.tasks.map((t) => "- " + t.title + " · " + t.verification),
          "請在 Web 或 VS Code 審核計畫。核准後可傳送 `#run`。",
          this.status(id),
        ].join("\n\n");
      } else {
        answer =
          (content === "#status"
            ? ""
            : "此計畫已進入 ACT。請在 Web 或 VS Code 追加指引，或用 `#run` 執行已核准的待辦。\n\n") +
          this.status(id);
      }
      signal.throwIfAborted();
      store.appendEvent(id, run, "SESSION_CHAT", { role: "assistant", content: answer, messageId });
      return answer;
    } catch (error) {
      store.appendEvent(id, run, "SESSION_CHAT", {
        role: "assistant",
        content: signal.aborted ? "已取消。" : "專案請求失敗，請在 Harness 查看。",
        failed: true,
        messageId,
      });
      throw error;
    }
  }

  private status(id: string) {
    const session = this.check(id);
    const task =
      session.executionMode === "CHAT_ONLY"
        ? undefined
        : taskCenter(this.services).tasks.find((t) => t.id === id);
    const state =
      session.executionMode === "CHAT_ONLY"
        ? this.grant.repoId
          ? "一般聊天 · 輸入 `#project 目標` 可連結 " + this.grant.repoId
          : "一般聊天 · 尚未授權專案"
        : session.repoId +
          " · " +
          session.workflowMode +
          " · " +
          (task?.state ?? session.status) +
          (task
            ? " · " + task.done + "/" + task.total + " · " + task.checkpoints + " 個檢查點"
            : "");
    return state + "\n\nScrapyard · `" + id + "`";
  }
}
