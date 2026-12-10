import { randomUUID } from "node:crypto";
import type { ToolScope } from "@scrapyard/plugins";
import {
  applyGoalOptionsRequestSchema,
  checkpointSchema,
  type JsonRpcRequest,
  type JsonRpcResponse,
  jsonRpcRequestSchema,
  jsonRpcResponseSchema,
  reviseGoalsRequestSchema,
  sessionParamsSchema,
  setThinkingLevelRequestSchema,
  steeringRequestSchema,
} from "@scrapyard/protocol";
import type { WebSocket } from "ws";
import type { ExternalCapabilityProvider } from "../plugins/core-plugins.js";
import type { Services } from "../services.js";
import { projectUiNotification } from "./ui-projection.js";

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timeout: NodeJS.Timeout;
};

type ClientState = {
  socket: WebSocket;
  sessionIds: Set<string>;
  lastSequences: Map<string, number>;
  unsubscribers: Map<string, () => void>;
  poll: NodeJS.Timeout;
  nodeId: string | null;
};

export class JsonRpcHost implements ExternalCapabilityProvider {
  private readonly clients = new Map<WebSocket, ClientState>();
  private readonly sessionNodes = new Map<string, ClientState>();
  private readonly nodes = new Map<string, ClientState>();
  private readonly pending = new Map<string | number, PendingRequest>();

  constructor(private readonly services: Services) {}

  attach(socket: WebSocket): void {
    const state: ClientState = {
      socket,
      sessionIds: new Set(),
      lastSequences: new Map(),
      unsubscribers: new Map(),
      poll: setInterval(() => this.streamEvents(state), 2_000),
      nodeId: null,
    };
    state.poll.unref();
    this.clients.set(socket, state);
    socket.on("message", (data) => {
      void this.receive(state, data.toString());
    });
    socket.on("close", () => this.detach(state));
    socket.on("error", () => this.detach(state));
  }

  close(): void {
    for (const state of this.clients.values()) {
      clearInterval(state.poll);
      for (const unsubscribe of state.unsubscribers.values()) {
        unsubscribe();
      }
      state.unsubscribers.clear();
      state.socket.close(1001, "server shutting down");
    }
    for (const request of this.pending.values()) {
      clearTimeout(request.timeout);
      request.reject(new Error("server shutting down"));
    }
    this.pending.clear();
    this.clients.clear();
    this.nodes.clear();
    this.sessionNodes.clear();
  }

  async call(
    capability: "lsp" | "mcp",
    method: string,
    parameters: Record<string, unknown>,
    scope: ToolScope,
  ): Promise<unknown> {
    return this.callNode(
      scope.sessionId,
      capability === "lsp" ? "node.ide_query" : "node.exec_sandbox",
      { ...parameters, method },
    );
  }

  async callNode(
    sessionId: string,
    method: "node.ide_query" | "node.lsp_refactor" | "node.apply_patch" | "node.exec_sandbox",
    parameters: Record<string, unknown>,
  ): Promise<unknown> {
    const state = this.sessionNodes.get(sessionId);
    if (!state) {
      throw new Error(`no VS Code node is attached to session ${sessionId}`);
    }
    return this.callClient(state, method, parameters);
  }

  listConnectedNodes(sessionId?: string): { nodeId: string; sessionIds: string[] }[] {
    const result: { nodeId: string; sessionIds: string[] }[] = [];
    for (const [nodeId, state] of this.nodes) {
      const boundSessions = [...this.sessionNodes.entries()]
        .filter(([, candidate]) => candidate === state)
        .map(([id]) => id);
      if (sessionId && !boundSessions.includes(sessionId)) {
        continue;
      }
      result.push({ nodeId, sessionIds: boundSessions });
    }
    return result;
  }

  async syncSessionToNode(
    sessionId: string,
  ): Promise<{ synced: boolean; bytes: number; result?: unknown }> {
    const session = this.services.engine.getSession(sessionId);
    this.services.policy.requireApplyPatch(session);
    const baseSha = await this.services.backend.headSha(session.repoPath);
    const checkpoint = await this.services.backend.createCheckpoint(
      session.worktreePath,
      session.id,
      "node-sync",
    );
    const diff = await this.services.backend.runCommand(session.worktreePath, [
      "git",
      "diff",
      "--binary",
      baseSha,
      checkpoint.sha,
    ]);
    if (diff.exitCode !== 0) {
      throw new Error(diff.stderr || "could not compute session diff for VS Code sync");
    }
    const patch = diff.stdout;
    if (!patch.trim()) {
      return { synced: false, bytes: 0 };
    }
    this.services.policy.validatePatch(patch);
    const result = await this.callNode(sessionId, "node.apply_patch", { patch });
    this.services.store.appendEvent(
      sessionId,
      this.services.store.getOrchestratorRunId(sessionId),
      "NODE_ACTIVITY",
      {
        kind: "sync_applied",
        bytes: Buffer.byteLength(patch),
      },
      { sourceClient: "VSCODE" },
    );
    return { synced: true, bytes: Buffer.byteLength(patch), result };
  }

  private async receive(state: ClientState, raw: string): Promise<void> {
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      state.socket.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: -1,
          error: { code: -32700, message: "invalid JSON" },
        } satisfies JsonRpcResponse),
      );
      return;
    }
    const response = jsonRpcResponseSchema.safeParse(decoded);
    if (response.success) {
      const pending = this.pending.get(response.data.id);
      if (pending) {
        clearTimeout(pending.timeout);
        this.pending.delete(response.data.id);
        if (response.data.error) {
          pending.reject(new Error(response.data.error.message));
        } else {
          pending.resolve(response.data.result);
        }
      }
      return;
    }
    const request = jsonRpcRequestSchema.safeParse(decoded);
    if (!request.success) {
      state.socket.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: -1,
          error: { code: -32600, message: "invalid JSON-RPC request" },
        } satisfies JsonRpcResponse),
      );
      return;
    }
    const result = await this.dispatch(state, request.data);
    state.socket.send(JSON.stringify(result));
  }

  private async dispatch(state: ClientState, request: JsonRpcRequest): Promise<JsonRpcResponse> {
    try {
      return {
        jsonrpc: "2.0",
        id: request.id,
        result: await this.handle(state, request.method, request.params),
      };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id: request.id,
        error: {
          code: -32603,
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  private async handle(
    state: ClientState,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    if (method === "session.list") {
      return {
        sessions: this.services.engine.listSessions(),
        repositories: await this.services.registry.list(),
        nodes: this.listConnectedNodes(),
      };
    }
    if (method === "session.create") {
      const repoId = requiredString(params, "repoId");
      const externalChatId =
        typeof params.externalChatId === "string" && params.externalChatId
          ? params.externalChatId
          : undefined;
      return this.services.engine.createSession(repoId, externalChatId);
    }
    if (method === "node.register") {
      const nodeId = requiredString(params, "nodeId");
      state.nodeId = nodeId;
      this.nodes.set(nodeId, state);
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : null;
      if (sessionId) {
        sessionParamsSchema.parse({ sessionId });
        this.sessionNodes.set(sessionId, state);
        this.services.store.appendEvent(
          sessionId,
          this.services.store.getOrchestratorRunId(sessionId),
          "NODE_ACTIVITY",
          { kind: "node_connected", nodeId },
          { sourceClient: "VSCODE" },
        );
      }
      return { nodeId, registered: true };
    }
    const sessionId = sessionParamsSchema.parse({ sessionId: params.sessionId }).sessionId;
    if (method === "session.attach") {
      this.services.store.getSession(sessionId);
      state.sessionIds.add(sessionId);
      const snapshot = this.snapshot(sessionId) as {
        events: { seq: number }[];
      };
      const latestSeq = snapshot.events.at(-1)?.seq ?? 0;
      state.lastSequences.set(sessionId, latestSeq);
      if (!state.unsubscribers.has(sessionId)) {
        const unsubStore = this.services.store.subscribe(sessionId, (event) => {
          const seen = state.lastSequences.get(sessionId) ?? 0;
          if (event.seq <= seen || state.socket.readyState !== 1) {
            return;
          }
          state.lastSequences.set(sessionId, event.seq);
          state.socket.send(
            JSON.stringify({
              event: "event.stream",
              payload: {
                event,
                ui: projectUiNotification(event),
                taskRoute: this.services.engine.taskRoute(sessionId),
              },
            }),
          );
        });
        const unsubDelta = this.services.deltaBus.subscribe(sessionId, (delta) => {
          if (state.socket.readyState !== 1) {
            return;
          }
          state.socket.send(
            JSON.stringify({
              event: "stream.delta",
              payload: delta,
            }),
          );
        });
        state.unsubscribers.set(sessionId, () => {
          unsubStore();
          unsubDelta();
        });
      }
      if (state.nodeId || params.role === "node") {
        this.sessionNodes.set(sessionId, state);
      }
      return snapshot;
    }
    if (method === "session.plan") {
      const objective = requiredString(params, "objective");
      return this.services.engine.generatePlan(sessionId, objective);
    }
    if (method === "session.act") {
      const profile =
        params.profile === "adaptive" || params.profile === "fast" || params.profile === "thorough"
          ? params.profile
          : undefined;
      return this.services.multiAgent.executeReadyTasks(
        sessionId,
        profile ? { profile } : undefined,
      );
    }
    if (method === "session.cancel" || method === "session.stop") {
      return this.services.multiAgent.cancel(sessionId);
    }
    if (method === "session.controls") {
      return this.services.controls.getState(sessionId);
    }
    if (method === "session.pause") {
      const reason = typeof params.reason === "string" ? params.reason : undefined;
      return this.services.controls.pause(sessionId, reason);
    }
    if (method === "session.continue") {
      return this.services.multiAgent.continueExecution(sessionId);
    }
    if (method === "session.retry") {
      const taskId = typeof params.taskId === "string" && params.taskId ? params.taskId : undefined;
      return this.services.multiAgent.retryTasks(sessionId, {
        ...(taskId ? { taskId } : {}),
        bumpThinking: params.bumpThinking === true,
        execute: params.execute !== false,
      });
    }
    if (method === "session.answer_now") {
      const note = typeof params.note === "string" ? params.note : undefined;
      return this.services.controls.requestAnswerNow(sessionId, note);
    }
    if (method === "session.set_thinking") {
      const level = setThinkingLevelRequestSchema.parse({ level: params.level }).level;
      return this.services.controls.setThinkingLevel(sessionId, level);
    }
    if (method === "session.more_thinking") {
      const note = typeof params.note === "string" ? params.note : undefined;
      return this.services.controls.moreThinking(sessionId, note);
    }
    if (method === "session.ultracode") {
      return this.services.controls.setUltracode(sessionId, params.enabled !== false);
    }
    if (method === "session.queue.list") {
      return this.services.controls.listQueue(sessionId, params.onlyQueued !== false);
    }
    if (method === "session.queue.add") {
      const content = requiredString(params, "content");
      return this.services.controls.enqueue(sessionId, content, "VSCODE");
    }
    if (method === "session.queue.clear") {
      return this.services.controls.clearQueue(sessionId);
    }
    if (method === "session.compact") {
      return this.services.multiAgent.compactNow(sessionId);
    }
    if (method === "session.fork") {
      const checkpointSha =
        typeof params.checkpointSha === "string" && params.checkpointSha
          ? checkpointSchema.shape.sha.parse(params.checkpointSha)
          : undefined;
      return this.services.engine.forkSession(sessionId, checkpointSha);
    }
    if (method === "goals.list") {
      if (!this.services.goals) {
        throw new Error("scrapyard-goal-mode plugin is not installed");
      }
      return this.services.goals.listGoals(sessionId);
    }
    if (method === "goals.revise") {
      if (!this.services.goals) {
        throw new Error("scrapyard-goal-mode plugin is not installed");
      }
      const { sessionId: _ignored, ...body } = params;
      return this.services.goals.reviseGoals(sessionId, reviseGoalsRequestSchema.parse(body));
    }
    if (method === "goals.options.list") {
      if (!this.services.goals) {
        throw new Error("scrapyard-goal-mode plugin is not installed");
      }
      return this.services.goals.listOptionSets(sessionId, params.onlyOpen === true);
    }
    if (method === "goals.options.apply") {
      if (!this.services.goals) {
        throw new Error("scrapyard-goal-mode plugin is not installed");
      }
      const optionSetId = requiredString(params, "optionSetId");
      const { sessionId: _s, optionSetId: _o, ...body } = params;
      return this.services.goals.applyOptionSet(
        sessionId,
        optionSetId,
        applyGoalOptionsRequestSchema.parse(body),
      );
    }
    if (method === "goals.options.dismiss") {
      if (!this.services.goals) {
        throw new Error("scrapyard-goal-mode plugin is not installed");
      }
      const optionSetId = requiredString(params, "optionSetId");
      const reason = typeof params.reason === "string" ? params.reason : undefined;
      return this.services.goals.dismissOptionSet(sessionId, optionSetId, reason);
    }
    if (method === "approval.respond") {
      const approvalId = requiredString(params, "approvalId");
      const note = typeof params.note === "string" ? params.note : undefined;
      return this.services.approvals.resolveApproval(
        sessionId,
        approvalId,
        params.approved === true,
        note,
      );
    }
    if (method === "session.sync_to_node") {
      return this.syncSessionToNode(sessionId);
    }
    if (method === "node.activity") {
      const kind = requiredString(params, "kind");
      const detail = typeof params.detail === "string" ? params.detail.slice(0, 2_000) : "";
      return this.services.store.appendEvent(
        sessionId,
        this.services.store.getOrchestratorRunId(sessionId),
        "NODE_ACTIVITY",
        { kind, detail, nodeId: state.nodeId },
        { sourceClient: "VSCODE" },
      );
    }
    if (method === "session.set_mode") {
      if (params.mode !== "ACT") {
        throw new Error("PLAN mode is entered by rejection or steering, not direct downgrade");
      }
      return this.services.engine.resolveApproval(sessionId, true);
    }
    if (method === "session.steer") {
      const input = steeringRequestSchema.parse(params);
      return this.services.engine.steer(sessionId, input.content, "VSCODE");
    }
    if (method === "checkpoint.restore") {
      const checkpoint = checkpointSchema.shape.sha.parse(params.checkpointSha);
      return this.services.engine.restoreCheckpoint(sessionId, checkpoint);
    }
    if (method === "approval.resolve") {
      return this.services.engine.resolveApproval(sessionId, params.approved === true);
    }
    throw new Error(`unsupported JSON-RPC method ${JSON.stringify(method)}`);
  }

  private snapshot(sessionId: string): unknown {
    return {
      session: this.services.store.getSession(sessionId),
      controls: this.services.controls.getState(sessionId),
      queuedPrompts: this.services.controls.listQueue(sessionId, true),
      events: this.services.store.listEvents(sessionId, 0, 500),
      recentDeltas: this.services.deltaBus.recent(sessionId, 80),
      tasks: this.services.store.listTasks(sessionId),
      goals: this.services.goals?.listGoals(sessionId) ?? [],
      openGoalOptionSets: this.services.goals?.listOptionSets(sessionId, true) ?? [],
      pendingApprovals: this.services.approvals.listPending(sessionId),
      taskRoute: this.services.engine.taskRoute(sessionId),
      checkpoints: this.services.store.listCheckpoints(sessionId),
      connectedNodes: this.listConnectedNodes(sessionId),
    };
  }

  private streamEvents(state: ClientState): void {
    for (const sessionId of state.sessionIds) {
      try {
        const after = state.lastSequences.get(sessionId) ?? 0;
        const events = this.services.store.listEvents(sessionId, after, 500);
        for (const event of events) {
          state.socket.send(
            JSON.stringify({
              event: "event.stream",
              payload: {
                event,
                taskRoute: this.services.engine.taskRoute(sessionId),
              },
            }),
          );
          state.lastSequences.set(sessionId, event.seq);
        }
      } catch (error) {
        state.socket.send(
          JSON.stringify({
            event: "event.stream.error",
            payload: { sessionId, error: errorMessage(error) },
          }),
        );
      }
    }
  }

  private detach(state: ClientState): void {
    clearInterval(state.poll);
    for (const unsubscribe of state.unsubscribers.values()) {
      unsubscribe();
    }
    state.unsubscribers.clear();
    this.clients.delete(state.socket);
    if (state.nodeId) {
      this.nodes.delete(state.nodeId);
    }
    for (const [sessionId, candidate] of this.sessionNodes) {
      if (candidate === state) {
        this.sessionNodes.delete(sessionId);
      }
    }
  }

  private callClient(
    state: ClientState,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const id = `${Date.now()}-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`client RPC ${method} timed out`));
      }, 30_000);
      timeout.unref();
      this.pending.set(id, { resolve, reject, timeout });
      state.socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }
}

function requiredString(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== "string" || !value) {
    throw new Error(`parameter ${JSON.stringify(key)} must be a non-empty string`);
  }
  return value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
