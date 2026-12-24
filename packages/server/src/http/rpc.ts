import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ToolScope } from "@scrapyard/plugins";
import {
  actRequestSchema,
  affectsTaskRoute,
  applyGoalOptionsRequestSchema,
  approvalRequestSchema,
  assemblyQuerySchema,
  attachRepositorySchema,
  type ConversationListItem,
  checkpointReviewRequestSchema,
  checkpointSchema,
  conversationCatalogChanged,
  createSessionRequestSchema,
  type EventRecord,
  type IdeCheckRequest,
  type IdeCheckResult,
  type IdeFleet,
  type IdeNode,
  type IdePresence,
  type IdeProfile,
  type IdeTool,
  ideCheckRequestSchema,
  ideLocationSchema,
  idePatchAckSchema,
  ideProfileSchema,
  ideQuerySchema,
  ideSyncRequestSchema,
  improvementChanged,
  type JsonRpcRequest,
  type JsonRpcResponse,
  jsonRpcRequestSchema,
  jsonRpcResponseSchema,
  organizeSessionRequestSchema,
  pluginInspectionRequestSchema,
  projectDecisionSchema,
  projectReviewRequestSchema,
  recipeRequestSchema,
  reviseGoalsRequestSchema,
  type SideChatRequest,
  sessionMessageRequestSchema,
  sessionParamsSchema,
  setThinkingLevelRequestSchema,
  sideChatKeySchema,
  sideChatRequestSchema,
  steeringRequestSchema,
  workflowRequestSchema,
} from "@scrapyard/protocol";
import type { WebSocket } from "ws";
import type { ExternalCapabilityProvider } from "../plugins/core-plugins.js";
import type { Services } from "../services.js";
import { chatReplyText, isTranscriptEvent } from "../store/event-store.js";
import {
  chooseNode,
  demandFor,
  diagnosticCounts,
  matches,
  type NodeDemand,
  type NodeMethod,
  projectNode,
} from "./ide-pool.js";
import { roundHistory } from "./integrations.js";
import type { OpenAiCompatibilityGateway } from "./openai-gateway.js";
import { recipes } from "./recipes.js";
import { SideChats } from "./side-chat.js";
import { taskCenter } from "./task-center.js";
import { projectUiNotification } from "./ui-projection.js";
import type { WebAccess } from "./web-access.js";
import { workflow } from "./workflow.js";
import { checkpointDocuments, review } from "./workspace.js";
import {
  affectsConversationCatalog,
  affectsOutput,
  outputUpdate,
  pendingApprovalCounts,
} from "./workspace-updates.js";

type PendingRequest = {
  owner: ClientState;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timeout: NodeJS.Timeout;
};

type ClientState = {
  socket: WebSocket;
  sessionIds: Set<string>;
  lastSequences: Map<string, number>;
  conversationViews: Set<string>;
  unsubscribers: Map<string, () => void>;
  poll: NodeJS.Timeout;
  nodeId: string | null;
  registration: { sessionId: string; worktreePath: string; profile: IdeProfile | null } | null;
  selected: {
    sessionId: string;
    ide: IdePresence["node"];
    role: "node" | "viewer" | undefined;
    watchNodes: boolean;
  } | null;
  heartbeat: NodeJS.Timeout | null;
  awaitingPong: { challenge: string; started: number } | null;
};

type NodeSlot = {
  owner: ClientState;
  sessionId: string;
  worktreePath: string;
  key: string;
  location: IdeNode["location"] | null;
  profile: IdeProfile | null;
  active: IdeTool | null;
  last: IdeNode["last"];
  latencyMs: number | null;
};

class NodeOutcomeUnknown extends Error {}

export class JsonRpcHost implements ExternalCapabilityProvider {
  private readonly clients = new Map<WebSocket, ClientState>();
  private readonly sessionNodes = new Map<string, Map<ClientState, NodeSlot>>();
  private readonly nodes = new Map<string, ClientState>();
  private readonly ideListeners = new Map<string, Set<() => void>>();
  private readonly pending = new Map<string | number, PendingRequest>();
  private readonly worktreeWrites = new Set<string>();
  private readonly stopOrganization: () => void;

  readonly sideChats: SideChats;

  constructor(
    private readonly services: Services,
    private readonly gateway?: OpenAiCompatibilityGateway,
    private readonly webAccess?: WebAccess,
    private readonly webUrl?: string,
  ) {
    this.sideChats = new SideChats(services.store);
    this.stopOrganization = services.store.subscribe("*", (event) => {
      if (event.eventType !== "SESSION_ORGANIZED") return;
      if (event.payload.archived === true) {
        // Keep transcript viewers, but restoring a conversation must not restore its old tickets.
        for (const state of this.clients.values()) {
          if (state.registration?.sessionId === event.sessionId) this.unregisterNode(state);
        }
      }
      this.notifyIde(event.sessionId);
    });
  }

  async askSideChat(request: SideChatRequest) {
    if (!this.gateway) throw new Error("Chat model is unavailable");
    const thread = await this.sideChats.ask(request, this.gateway);
    if (request.previousTurns === 0) {
      for (const client of this.clients.values()) {
        if (client.unsubscribers.has("catalog") && client.socket.readyState === 1)
          client.socket.send(JSON.stringify({ event: conversationCatalogChanged, payload: {} }));
      }
    }
    return thread;
  }

  attach(socket: WebSocket): void {
    const state: ClientState = {
      socket,
      sessionIds: new Set(),
      lastSequences: new Map(),
      conversationViews: new Set(),
      unsubscribers: new Map(),
      poll: setInterval(() => this.streamEvents(state), 2_000),
      nodeId: null,
      registration: null,
      selected: null,
      heartbeat: null,
      awaitingPong: null,
    };
    state.poll.unref();
    this.clients.set(socket, state);
    socket.on("message", (data) => {
      void this.receive(state, data.toString());
    });
    socket.on("pong", (payload: Buffer) => {
      const sample = state.awaitingPong;
      if (!sample || payload.toString() !== sample.challenge) return;
      state.awaitingPong = null;
      const sessionId = state.selected?.sessionId;
      const slot = sessionId ? this.sessionNodes.get(sessionId)?.get(state) : undefined;
      if (slot?.profile) {
        slot.latencyMs = Math.round(performance.now() - sample.started);
        this.notifyIde(slot.sessionId);
      }
    });
    socket.on("close", () => this.detach(state));
    socket.on("error", () => this.detach(state));
  }

  close(): void {
    this.stopOrganization();
    for (const state of this.clients.values()) {
      this.detach(state);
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
    this.ideListeners.clear();
  }

  // Only inspect conversations with live IDE connections. Both the SSE feed and
  // the fleet must expose exactly the same projection, including ticket identity.
  private presence(only?: string) {
    const active = new Map<string, IdePresence>();
    for (const { selected, socket } of this.clients.values()) {
      if (!selected?.ide || socket.readyState !== 1) continue;
      const id = selected.sessionId;
      if (only !== undefined && id !== only) continue;
      const current = active.get(id) ?? { viewers: 0, remoteViewers: 0, node: null };
      current.viewers++;
      if (selected.ide === "remote") current.remoteViewers++;
      active.set(id, current);
    }
    for (const [id, current] of active) {
      if (this.services.store.getConversation(id).archived) {
        active.delete(id);
        continue;
      }
      const pool: IdeNode[] = [];
      for (const slot of this.sessionNodes.get(id)?.values() ?? []) {
        if (!this.isOwner(slot)) continue;
        current.node ??= slot.location;
        const entry = projectNode(slot);
        if (entry) pool.push(entry);
      }
      if (pool[0]) {
        current.pool = pool;
        current.node = pool[0].location;
      }
    }
    return active;
  }

  ideFleet(): IdeFleet {
    return {
      sessions: Array.from(this.presence(), ([sessionId, presence]) => ({ sessionId, presence })),
    };
  }

  subscribeIde(sessionId: string, notify: (presence: IdePresence) => void) {
    const listeners = this.ideListeners.get(sessionId) ?? new Set();
    this.ideListeners.set(sessionId, listeners);
    let last: IdePresence | undefined;
    const publish = () => {
      const next = this.presence(sessionId).get(sessionId) ?? {
        viewers: 0,
        remoteViewers: 0,
        node: null,
      };
      if (isDeepStrictEqual(last, next)) return;
      last = next;
      notify(next);
    };
    listeners.add(publish);
    publish();
    return () => {
      listeners.delete(publish);
      if (!listeners.size) this.ideListeners.delete(sessionId);
    };
  }

  private notifyIde(sessionId: string) {
    for (const publish of this.ideListeners.get(sessionId) ?? []) publish();
  }

  private unregisterNode(state: ClientState) {
    if (state.nodeId && this.nodes.get(state.nodeId) === state) this.nodes.delete(state.nodeId);
    if (state.registration) this.unrouteNode(state.registration.sessionId, state);
    state.registration = null;
    state.nodeId = null;
  }

  private unrouteNode(sessionId: string, owner: ClientState) {
    const session = this.sessionNodes.get(sessionId);
    if (!session?.delete(owner)) return;
    if (!session.size) this.sessionNodes.delete(sessionId);
    for (const [id, request] of this.pending) {
      if (request.owner !== owner) continue;
      clearTimeout(request.timeout);
      this.pending.delete(id);
      request.reject(new NodeOutcomeUnknown("VS Code node detached"));
    }
    this.nodeChanged(sessionId);
  }

  private routeNode(sessionId: string, owner: ClientState) {
    const registration = owner.registration;
    if (!registration || registration.sessionId !== sessionId)
      throw new Error("IDE registration required");
    const session = this.sessionNodes.get(sessionId) ?? new Map<ClientState, NodeSlot>();
    if (session.has(owner)) return;
    session.set(owner, {
      owner,
      sessionId,
      worktreePath: registration.worktreePath,
      key: randomUUID(),
      location: owner.selected?.ide ?? null,
      profile: registration.profile,
      active: null,
      last: null,
      latencyMs: null,
    });
    this.sessionNodes.set(sessionId, session);
    this.nodeChanged(sessionId);
  }

  private nodeChanged(sessionId: string) {
    this.notifyIde(sessionId);
    // The legacy monitor refreshes its authenticated node list without a stored connection event.
    for (const { selected, socket } of this.clients.values()) {
      if (selected?.sessionId === sessionId && selected.watchNodes && socket.readyState === 1)
        socket.send(JSON.stringify({ event: "node.changed", payload: {} }));
    }
  }

  private select(state: ClientState, next: ClientState["selected"]) {
    const previous = state.selected;
    state.selected = next;
    if (previous) {
      const id = previous.sessionId;
      if (id !== next?.sessionId || next.role !== "node" || previous.ide !== next.ide)
        this.unrouteNode(id, state);
      if (id !== next?.sessionId) {
        // Other RPC observers may follow several conversations. An IDE has one active chat.
        if (previous.ide) {
          state.unsubscribers.get(id)?.();
          state.unsubscribers.delete(id);
          state.sessionIds.delete(id);
          state.lastSequences.delete(id);
          state.conversationViews.delete(id);
        }
        this.notifyIde(id);
      }
    }
    if (next) {
      if (next.role === "node") this.routeNode(next.sessionId, state);
      this.notifyIde(next.sessionId);
    }
    if (!next?.ide && state.heartbeat) {
      clearInterval(state.heartbeat);
      state.heartbeat = null;
      state.awaitingPong = null;
    }
    if (next?.ide && !state.heartbeat) {
      state.heartbeat = setInterval(() => {
        if (state.awaitingPong || state.socket.readyState !== 1) {
          this.detach(state);
          state.socket.terminate();
          return;
        }
        state.awaitingPong = { challenge: randomUUID(), started: performance.now() };
        state.socket.ping(state.awaitingPong.challenge);
      }, 20_000);
      state.heartbeat.unref();
    }
  }

  async call(
    capability: "lsp" | "mcp",
    method: string,
    parameters: Record<string, unknown>,
    scope: ToolScope,
  ): Promise<unknown> {
    if (capability !== "lsp") throw new Error("MCP runs only through the server hub");
    const query = { ...parameters, operation: method };
    this.requireRun(scope);
    return this.callNode(scope.sessionId, "node.ide_query", query);
  }

  private requireRun(scope: ToolScope) {
    const run = this.services.store.getAgentRun(scope.agentRunId);
    if (run.sessionId !== scope.sessionId) throw new Error("IDE session mismatch");
    this.requireWorktree(scope.sessionId, run.worktreePath);
  }

  canQuery(scope: ToolScope, query: Record<string, unknown>): boolean {
    try {
      this.requireRun(scope);
      const wire = { ...query };
      if (wire.operation !== "getDiagnostics") delete wire.language;
      ideQuerySchema.parse(wire);
      this.availableNode(scope.sessionId, demandFor("node.ide_query", query));
      return true;
    } catch {
      return false;
    }
  }

  private requireWorktree(sessionId: string, path: unknown) {
    const session = this.services.store.getSession(sessionId);
    if (!session.worktreePath || session.worktreePath !== path || session.archived)
      throw new Error("IDE worktree mismatch");
  }

  private isOwner(slot: NodeSlot) {
    const { owner, sessionId } = slot;
    return (
      this.sessionNodes.get(sessionId)?.get(owner) === slot &&
      owner.socket.readyState === 1 &&
      this.clients.get(owner.socket) === owner &&
      owner.nodeId !== null &&
      this.nodes.get(owner.nodeId) === owner &&
      owner.registration?.sessionId === sessionId &&
      owner.registration.worktreePath === slot.worktreePath &&
      owner.selected?.sessionId === sessionId &&
      (owner.selected.role === "node" ||
        (!slot.profile && !owner.selected.ide && !owner.selected.role))
    );
  }

  private pinned(slot: NodeSlot, demand: NodeDemand) {
    if (!this.isOwner(slot) || !matches(slot, demand)) throw new Error("VS Code node unavailable");
    this.requireWorktree(slot.sessionId, slot.worktreePath);
  }

  private availableNode(sessionId: string, demand: NodeDemand) {
    const candidates = [...(this.sessionNodes.get(sessionId)?.values() ?? [])];
    const slot = chooseNode(
      candidates.filter((node) => this.isOwner(node)),
      demand,
    );
    this.pinned(slot, demand);
    return slot;
  }

  // Reserve before the first await, including before any checkpoint. The sender retains
  // this exact slot object; a reconnect, even under the same nodeId, cannot inherit work.
  private async withNode<T>(
    sessionId: string,
    demand: NodeDemand,
    run: (
      slot: NodeSlot,
      send: (method: NodeMethod, params: Record<string, unknown>) => Promise<unknown>,
    ) => Promise<T>,
  ): Promise<T> {
    const slot = this.availableNode(sessionId, demand);
    // Distinct editor windows may share the exact checkout. Reserve it before
    // computing the checkpoint, and keep it until the selected editor replies.
    const writes =
      demand.tool === "patch" || demand.tool === "refactor" || demand.tool === "command";
    if (writes) {
      if (this.worktreeWrites.has(slot.worktreePath)) throw new Error("IDE worktree busy");
      this.worktreeWrites.add(slot.worktreePath);
    }
    slot.active = demand.tool;
    const started = performance.now();
    let outcome: NonNullable<IdeNode["last"]>["outcome"] = "failed";
    try {
      this.notifyIde(sessionId);
      const result = await run(slot, async (method, params) => {
        this.pinned(slot, demand);
        return this.callClient(slot.owner, method, params);
      });
      outcome = "succeeded";
      return result;
    } catch (error) {
      if (error instanceof NodeOutcomeUnknown) outcome = "unknown";
      throw error;
    } finally {
      if (writes) this.worktreeWrites.delete(slot.worktreePath);
      slot.last = { tool: demand.tool, outcome, ms: Math.round(performance.now() - started) };
      slot.active = null;
      this.notifyIde(sessionId);
    }
  }

  async callNode(
    sessionId: string,
    method: NodeMethod,
    parameters: Record<string, unknown>,
    target?: string,
  ): Promise<unknown> {
    const demand = demandFor(method, parameters, target);
    const wire = { ...parameters };
    if (
      method === "node.ide_query" &&
      wire.operation === undefined &&
      typeof wire.method === "string"
    ) {
      wire.operation = wire.method;
      delete wire.method;
    }
    if (demand.tool !== "diagnostics") delete wire.language;
    return this.withNode(sessionId, demand, (_, send) => send(method, wire));
  }

  async checkNode(sessionId: string, options: IdeCheckRequest): Promise<IdeCheckResult> {
    const parsed = ideCheckRequestSchema.safeParse(options);
    if (!parsed.success) throw new Error("Invalid IDE check");
    const { target, language } = parsed.data;
    return this.withNode(
      sessionId,
      { tool: "diagnostics", target, language, legacy: false },
      async (slot, send) => {
        const started = performance.now();
        const response = await send("node.ide_query", {
          operation: "getDiagnostics",
          ...(language ? { language } : {}),
        });
        return {
          key: slot.key,
          ...diagnosticCounts(response),
          ms: Math.round(performance.now() - started),
        };
      },
    );
  }

  listConnectedNodes(sessionId?: string): { nodeId: string; sessionIds: string[] }[] {
    const result: { nodeId: string; sessionIds: string[] }[] = [];
    for (const [nodeId, state] of this.nodes) {
      const boundSessions = [...this.sessionNodes.entries()]
        .filter(([, candidates]) => candidates.has(state))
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
    target?: string,
    authorized: () => boolean = () => true,
  ): Promise<{ synced: boolean; bytes: number; current?: boolean; result?: unknown }> {
    const session = this.services.engine.getSession(sessionId);
    this.services.policy.requireApplyPatch(session);
    const demand: NodeDemand = { tool: "patch", target, legacy: target === undefined };
    return this.withNode(sessionId, demand, async (slot, send) => {
      const verify = () => {
        if (!authorized()) throw new Error("IDE sync authorization expired");
        this.pinned(slot, demand);
        this.services.policy.requireApplyPatch(this.services.engine.getSession(sessionId));
      };
      verify();
      const baseSha = await this.services.backend.headSha(session.repoPath);
      verify();
      const checkpoint = await this.services.backend.createCheckpoint(
        session.worktreePath,
        session.id,
        "node-sync",
      );
      verify();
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
      verify();
      const patch = diff.stdout;
      if (!patch.trim()) {
        return { synced: false, bytes: 0 };
      }
      this.services.policy.validatePatch(patch);
      const result = await send("node.apply_patch", {
        patch,
        ...(slot.profile ? { checkpoint: checkpoint.sha } : {}),
      });
      const current = idePatchAckSchema.parse(result).current === true;
      this.services.store.appendEvent(
        sessionId,
        this.services.store.getOrchestratorRunId(sessionId),
        "NODE_ACTIVITY",
        {
          kind: current ? "sync_current" : "sync_applied",
          bytes: Buffer.byteLength(patch),
        },
        { sourceClient: "VSCODE" },
      );
      return { synced: true, bytes: Buffer.byteLength(patch), current, result };
    });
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
      if (pending?.owner === state) {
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
    if (method === "project.github.review" || method === "project.github.decide") {
      if (method === "project.github.review") {
        const { code, provider } = projectReviewRequestSchema.parse(params);
        return this.services.projectSources.review(code, undefined, provider);
      }
      const { code, approved, provider } = projectDecisionSchema.parse(params);
      this.services.projectSources.review(code, approved, provider);
      return { approved };
    }
    if (method === "web.pair.approve" || method === "observer.pair.approve") {
      if (!this.webAccess) throw new Error("Browser pairing is unavailable");
      this.webAccess.approve(
        requiredString(params, "code"),
        method === "observer.pair.approve" ? "observer" : "web",
      );
      return { approved: true };
    }
    if (method === "workspace.tasks" || method === "session.catalog") {
      const feed = this.services.improvement;
      if (feed && !state.unsubscribers.has("improvement")) {
        const publish = () => {
          if (state.socket.readyState === 1)
            state.socket.send(
              JSON.stringify({ event: improvementChanged, payload: feed.snapshot() }),
            );
        };
        state.unsubscribers.set("improvement", feed.subscribe(publish));
        publish();
      }
    }
    if (method === "workspace.tasks") return taskCenter(this.services);
    if (method === "workflow.board")
      return workflow(this.services, workflowRequestSchema.parse(params), "VSCODE");
    if (method === "plugins.assembly")
      return roundHistory(this.services, assemblyQuerySchema.parse(params));
    if (method === "plugins.recipes")
      return recipes(this.services, recipeRequestSchema.parse(params), "VSCODE");
    if (method === "plugins.inspect")
      return this.services.inspectPlugins(pluginInspectionRequestSchema.parse(params).objective);
    if (method === "session.catalog") {
      if (!state.unsubscribers.has("catalog")) {
        state.unsubscribers.set(
          "catalog",
          this.services.store.subscribe("*", (event) => {
            if (state.socket.readyState === 1 && affectsConversationCatalog(event))
              state.socket.send(JSON.stringify({ event: conversationCatalogChanged, payload: {} }));
          }),
        );
      }
      const counts = pendingApprovalCounts(this.services);
      const sessions = this.services.store.listConversations().map(
        (s): ConversationListItem => ({
          id: s.id,
          title: s.title || s.plan?.objective || s.repoId || "新對話",
          ...(s.archived !== undefined ? { archived: s.archived } : {}),
          repoId: s.repoId,
          workflowMode: s.workflowMode,
          status: s.status,
          pendingToolApprovals: counts.get(s.id) ?? 0,
        }),
      );
      if (params.includeSideChats !== true) return sessions;
      const visible = new Set(sessions.map((s) => s.id));
      return { sessions, sideChats: this.sideChats.list().filter((t) => visible.has(t.sessionId)) };
    }
    if (method === "session.list") {
      return {
        sessions: this.services.store.listConversations(),
        repositoryRoot: this.services.registry.root,
        webUrl: this.webUrl,
        repositories: await this.services.registry.list(),
        nodes: this.listConnectedNodes(),
      };
    }
    if (method === "session.create") {
      if (params.reuseWorkflow !== undefined) {
        const { reuseWorkflow } = createSessionRequestSchema.parse(params);
        if (reuseWorkflow) return this.services.engine.reuseWorkflow(reuseWorkflow);
      }
      const repoId = params.repoId === undefined ? undefined : requiredString(params, "repoId");
      const externalChatId =
        typeof params.externalChatId === "string" && params.externalChatId
          ? params.externalChatId
          : undefined;
      return this.services.engine.createSession(repoId, externalChatId);
    }
    if (method === "node.register") {
      this.unregisterNode(state);
      const nodeId = requiredString(params, "nodeId");
      const sessionId =
        params.sessionId === undefined
          ? null
          : sessionParamsSchema.parse({ sessionId: params.sessionId }).sessionId;
      const profile = params.profile === undefined ? null : ideProfileSchema.parse(params.profile);
      if (sessionId && this.services.store.getConversation(sessionId).archived)
        throw new Error("Restore the conversation before registering an IDE");
      if (profile || params.worktreePath !== undefined) {
        if (!sessionId) throw new Error("IDE session required");
        this.requireWorktree(sessionId, params.worktreePath);
      }
      const owner = this.nodes.get(nodeId);
      if (owner && owner !== state) throw new Error("Node already registered");
      if (sessionId)
        state.registration = {
          sessionId,
          profile,
          worktreePath: this.services.store.getConversation(sessionId).worktreePath,
        };
      state.nodeId = nodeId;
      this.nodes.set(nodeId, state);
      const previous = state.selected;
      // Older RPC clients explicitly register after a role-less attach. Never upgrade a viewer.
      if (
        !profile &&
        sessionId &&
        previous?.sessionId === sessionId &&
        !previous.ide &&
        !previous.role
      )
        this.routeNode(sessionId, state);
      return { nodeId, registered: true };
    }
    if (method === "node.profile") {
      try {
        const sessionId = sessionParamsSchema.parse({ sessionId: params.sessionId }).sessionId;
        const slot = this.sessionNodes.get(sessionId)?.get(state);
        if (
          !slot?.profile ||
          !state.registration ||
          state.selected?.role !== "node" ||
          state.selected.sessionId !== sessionId ||
          Object.keys(params).some((k) => k !== "sessionId" && k !== "profile")
        )
          throw new Error("Attach to this worktree as a registered IDE first");
        this.requireWorktree(sessionId, slot.worktreePath);
        const profile = ideProfileSchema.parse(params.profile);
        slot.profile = state.registration.profile = profile;
        this.notifyIde(sessionId);
        return { updated: true };
      } catch {
        this.unregisterNode(state);
        throw new Error("IDE profile rejected");
      }
    }
    const sessionId = sessionParamsSchema.parse({ sessionId: params.sessionId }).sessionId;
    if (method === "session.organize") {
      // Catalog actions also apply to conversations the IDE has not opened.
      const { sessionId: _ignored, ...body } = params;
      return this.services.store.organizeConversation(
        sessionId,
        organizeSessionRequestSchema.parse(body),
        "VSCODE",
      );
    }
    if (method === "session.checkpoints") {
      if (!state.sessionIds.has(sessionId)) throw new Error("Attach to the conversation first");
      return this.services.store
        .listCheckpoints(sessionId)
        .map(({ sha, label }) => ({ sha, label }));
    }
    if (method === "session.refinement") {
      if (!state.sessionIds.has(sessionId)) throw new Error("Attach to the conversation first");
      return this.services.store.refinementReport(sessionId);
    }
    if (method === "session.review") {
      if (!state.sessionIds.has(sessionId)) throw new Error("Attach to the conversation first");
      const { sha, file } = checkpointReviewRequestSchema.parse({
        sha: params.sha,
        file: params.file,
      });
      return file
        ? checkpointDocuments(this.services, sessionId, sha, file)
        : { files: (await review(this.services, sessionId, sha)).files };
    }
    if (method === "session.repository") {
      if (!state.sessionIds.has(sessionId)) throw new Error("Attach to the conversation first");
      return this.services.engine.attachRepository(
        sessionId,
        attachRepositorySchema.parse({ repoId: params.repoId }).repoId,
      );
    }
    if (method === "session.sideChat.get" || method === "session.sideChat.ask") {
      if (!state.sessionIds.has(sessionId)) throw new Error("Attach to the conversation first");
      if (method === "session.sideChat.get") {
        const { sideId } = sideChatKeySchema.parse(params);
        const thread = this.sideChats.get(sessionId, sideId);
        if (!thread) throw new Error("Side chat not found");
        return thread;
      }
      return this.askSideChat(sideChatRequestSchema.parse(params));
    }
    if (method === "session.chat") {
      if (!this.gateway || !state.sessionIds.has(sessionId))
        throw new Error("Attach to the session first");
      const message = sessionMessageRequestSchema.parse({
        content: params.content,
        messageId: params.messageId,
        attachments: params.attachments,
        chatOnly: params.chatOnly,
      });
      if (
        message.chatOnly &&
        this.services.store.getConversation(sessionId).executionMode !== "CHAT_ONLY"
      )
        throw new Error("This conversation is no longer chat-only");
      return this.gateway.sessionChat(
        sessionId,
        message.content,
        "VSCODE",
        message.messageId,
        message.attachments,
      );
    }
    if (method === "session.attach") {
      const ide = params.ide === undefined ? null : ideLocationSchema.parse(params.ide);
      const role = params.role;
      if (role !== undefined && role !== "viewer" && role !== "node")
        throw new Error("Invalid session role");
      if (role === "node") {
        if (!state.nodeId || state.registration?.sessionId !== sessionId)
          throw new Error("Register this conversation's node before attaching");
        if (state.registration.profile) {
          if (!ide) throw new Error("IDE location required");
          this.requireWorktree(sessionId, state.registration.worktreePath);
        }
      }
      const compact = params.view === "conversation";
      const snapshot = this.snapshot(sessionId, compact);
      state.sessionIds.add(sessionId);
      if (compact) state.conversationViews.add(sessionId);
      else state.conversationViews.delete(sessionId);
      state.lastSequences.set(
        sessionId,
        compact
          ? this.services.store.latestEventSequence(sessionId)
          : ((snapshot as { events: EventRecord[] }).events.at(-1)?.seq ?? 0),
      );
      if (!state.unsubscribers.has(sessionId)) {
        const unsubStore = this.services.store.subscribe(sessionId, (event) => {
          const seen = state.lastSequences.get(sessionId) ?? 0;
          if (event.seq <= seen || state.socket.readyState !== 1) {
            return;
          }
          state.lastSequences.set(sessionId, event.seq);
          this.sendEvent(state, event);
        });
        const unsubDelta = this.services.deltaBus.subscribe(sessionId, (delta) => {
          if (state.socket.readyState !== 1 || state.conversationViews.has(sessionId)) {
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
      this.select(state, { sessionId, ide, role, watchNodes: params.watchNodes === true });
      return snapshot;
    }
    if (method === "session.controls") {
      return this.services.controls.getState(sessionId);
    }
    if (method === "session.set_thinking") {
      const level = setThinkingLevelRequestSchema.parse({ level: params.level }).level;
      return this.services.controls.setThinkingLevel(sessionId, level);
    }
    if (method === "session.more_thinking") {
      const note = typeof params.note === "string" ? params.note : undefined;
      return this.services.controls.moreThinking(sessionId, note);
    }
    this.services.store.getSession(sessionId);
    if (method === "session.plan") {
      const objective = requiredString(params, "objective");
      return this.services.engine.generatePlan(sessionId, objective);
    }
    if (method === "session.act" || method === "session.continue") {
      const request = actRequestSchema.parse({
        profile: params.profile,
        harness2: params.harness2,
      });
      return method === "session.act"
        ? this.services.multiAgent.executeReadyTasks(sessionId, request)
        : this.services.multiAgent.continueExecution(sessionId, request);
    }
    if (method === "session.cancel" || method === "session.stop") {
      return this.services.multiAgent.cancel(sessionId);
    }
    if (method === "session.pause") {
      const reason = typeof params.reason === "string" ? params.reason : undefined;
      return this.services.controls.pause(sessionId, reason);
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
      const slot = this.sessionNodes.get(sessionId)?.get(state);
      if (!slot) throw new Error("Attach this IDE before syncing");
      const { target } = ideSyncRequestSchema.parse({ target: params.target });
      if (target !== undefined && (target !== slot.key || !slot.profile))
        throw new Error("IDE target mismatch");
      if (slot.profile) return this.syncSessionToNode(sessionId, slot.key);
      if (this.sessionNodes.get(sessionId)?.size !== 1) throw new Error("Ambiguous legacy IDE");
      return this.syncSessionToNode(sessionId);
    }
    if (method === "node.activity") {
      const slot = this.sessionNodes.get(sessionId)?.get(state);
      if (!slot || !this.isOwner(slot) || params.kind !== "file_saved")
        throw new Error("Invalid IDE activity");
      this.requireWorktree(sessionId, slot.worktreePath);
      return this.services.store.appendEvent(
        sessionId,
        this.services.store.getOrchestratorRunId(sessionId),
        "NODE_ACTIVITY",
        { kind: "file_saved" },
        { sourceClient: "VSCODE" },
      );
    }
    if (method === "session.set_mode") {
      if (params.mode !== "ACT") {
        throw new Error("PLAN mode is entered by rejection or steering, not direct downgrade");
      }
      return this.services.engine.resolveApproval(
        sessionId,
        true,
        approvalRequestSchema.shape.planSeq.parse(params.planSeq),
      );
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
      const input = approvalRequestSchema.parse({
        approved: params.approved,
        planSeq: params.planSeq,
      });
      return this.services.engine.resolveApproval(sessionId, input.approved, input.planSeq);
    }
    throw new Error(`unsupported JSON-RPC method ${JSON.stringify(method)}`);
  }

  private snapshot(sessionId: string, compact = false): unknown {
    const session = this.services.store.getConversation(sessionId);
    if (compact) {
      const project = session.executionMode !== "CHAT_ONLY";
      return {
        session,
        ...outputUpdate(this.services.store, sessionId),
        messages: this.services.store.sessionMessages(sessionId).messages,
        diagnostics: this.services.store.diagnosticEvents(sessionId),
        pendingApprovals: project
          ? this.services.approvals
              .listPending(sessionId)
              .map(({ id, summary, tool }) => ({ id, summary, tool }))
          : [],
        taskRoute: project ? this.services.engine.taskRoute(sessionId) : undefined,
      };
    }
    if (session.executionMode === "CHAT_ONLY")
      return {
        session,
        messages: this.services.store.sessionMessages(sessionId).messages,
        events: this.services.store.listEvents(sessionId, 0, 500),
      };
    return {
      session: this.services.store.getSession(sessionId),
      messages: this.services.store.sessionMessages(sessionId).messages,
      controls: this.services.controls.getState(sessionId),
      queuedPrompts: this.services.controls.listQueue(sessionId, true),
      events: this.services.store.listEvents(sessionId, 0, 500),
      recentDeltas: this.services.deltaBus.recent(sessionId, 80),
      diagnostics: this.services.store.diagnosticEvents(sessionId),
      tasks: this.services.store.listTasks(sessionId),
      goals: this.services.goals?.listGoals(sessionId) ?? [],
      openGoalOptionSets: this.services.goals?.listOptionSets(sessionId, true) ?? [],
      pendingApprovals: this.services.approvals.listPending(sessionId),
      taskRoute:
        this.services.store.getConversation(sessionId).executionMode === "CHAT_ONLY"
          ? undefined
          : this.services.engine.taskRoute(sessionId),
      checkpoints: this.services.store.listCheckpoints(sessionId),
      connectedNodes: this.listConnectedNodes(sessionId),
    };
  }

  private sendEvent(state: ClientState, record: EventRecord): void {
    const { sessionId, seq, eventType, createdAt, sourceClient, payload } = record;
    const compact = state.conversationViews.has(sessionId);
    if (compact && eventType === "SESSION_CHAT" && !isTranscriptEvent(record)) return;
    const uiPayload =
      eventType === "SESSION_CHAT"
        ? {
            role: payload.role,
            content:
              payload.role === "assistant"
                ? chatReplyText(String(payload.content))
                : payload.content,
            failed: payload.failed,
            ...(payload.role === "user" && payload.attachments
              ? { attachments: payload.attachments }
              : {}),
          }
        : eventType === "SESSION_REPOSITORY_ATTACHED"
          ? { repoId: payload.repoId }
          : eventType === "APPROVAL_REQUESTED" || eventType === "APPROVAL_RESOLVED"
            ? { approvalId: payload.approvalId, summary: payload.summary, tool: payload.tool }
            : compact && affectsOutput(record)
              ? outputUpdate(this.services.store, sessionId)
              : {};
    const taskRoute =
      affectsTaskRoute(eventType) &&
      this.services.store.getConversation(sessionId).executionMode !== "CHAT_ONLY"
        ? this.services.engine.taskRoute(sessionId)
        : undefined;
    state.socket.send(
      JSON.stringify({
        event: "event.stream",
        payload: {
          event: compact
            ? { sessionId, seq, eventType, createdAt, sourceClient, payload: uiPayload }
            : record,
          ui: compact ? undefined : projectUiNotification(record),
          taskRoute,
        },
      }),
    );
  }

  private streamEvents(state: ClientState): void {
    for (const sessionId of state.sessionIds) {
      try {
        const after = state.lastSequences.get(sessionId) ?? 0;
        const events = this.services.store.listEvents(sessionId, after, 500);
        for (const event of events) {
          this.sendEvent(state, event);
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
    if (!this.clients.delete(state.socket)) return;
    clearInterval(state.poll);
    for (const unsubscribe of state.unsubscribers.values()) {
      unsubscribe();
    }
    state.unsubscribers.clear();
    this.unregisterNode(state);
    this.select(state, null);
  }

  private callClient(
    state: ClientState,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const id = `${Date.now()}-${randomUUID()}`;
    const frame = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new NodeOutcomeUnknown(`client RPC ${method} timed out`));
      }, 30_000);
      timeout.unref();
      this.pending.set(id, { owner: state, resolve, reject, timeout });
      const failed = () => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timeout);
        reject(new NodeOutcomeUnknown("IDE delivery unconfirmed"));
      };
      try {
        state.socket.send(frame, (error) => {
          if (error) failed();
        });
      } catch {
        failed();
      }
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
