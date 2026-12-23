import {
  type ActivatedPrompt,
  type ActivatedSkill,
  type ActRequest,
  type ApplyPatchInput,
  type AssemblyQuery,
  type AstRewriteInput,
  activatedPromptSchema,
  activatedSkillSchema,
  assemblyHistorySchema,
  assemblyQuerySchema,
  type EventRecord,
  type EvolutionMetrics,
  type EvolutionProposal,
  type ExecutionProfile,
  eventSchema,
  evolutionMetricSchema,
  evolutionProposalSchema,
  type InstalledPlugin,
  installedPluginSchema,
  type JsonRpcRequest,
  type JsonRpcResponse,
  jsonRpcResponseSchema,
  type LspCheckInput,
  type LspRefactorInput,
  type MultiAgentResult,
  type MutationResult,
  multiAgentResultSchema,
  mutationResultSchema,
  type PlanSpec,
  type PromptCatalogEntry,
  planSpecSchema,
  pluginInspectionSchema,
  promptCatalogEntrySchema,
  type QueuedPrompt,
  queuedPromptSchema,
  type RecipeRequest,
  type RefinementReport,
  recipeBookSchema,
  recipeRequestSchema,
  refinementReportSchema,
  type Session,
  type SessionControlState,
  type SkillCatalogEntry,
  type SteeringMessage,
  sessionControlStateSchema,
  sessionSchema,
  skillCatalogEntrySchema,
  steeringMessageSchema,
  type TaskRoute,
  type TaskSubmission,
  type TermExecInput,
  type TerminalResult,
  type TermSessionInput,
  type ThinkingLevel,
  type ToolResult,
  taskCenterSchema,
  taskReceiptSchema,
  taskRouteSchema,
  taskSubmissionSchema,
  terminalResultSchema,
  toolResultSchema,
  type WorkflowRequest,
  type WorkflowReuse,
  type WorkRequest,
  workBoardSchema,
  workflowBoardSchema,
  workflowRequestSchema,
  workflowReuseSchema,
  workRequestSchema,
} from "@scrapyard/protocol";
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type RpcSocket = {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(
    type: "open" | "error" | "close" | "message",
    listener: (event: { data?: unknown }) => void,
    options?: { once?: boolean },
  ): void;
};

export type RpcSocketFactory = (url: string) => RpcSocket;

export class ScrapyardClient {
  workBoard(input: WorkRequest = { action: "read" }) {
    return this.request("/v1/workspace/projects/work", workBoardSchema, {
      method: "POST",
      body: JSON.stringify(workRequestSchema.parse(input)),
    });
  }
  constructor(
    readonly baseUrl: string,
    private readonly fetchImplementation: FetchLike = fetch,
  ) {}

  taskCenter() {
    return this.request("/v1/workspace/tasks", taskCenterSchema, {});
  }

  submitTask(input: TaskSubmission) {
    return this.request("/v1/workspace/tasks", taskReceiptSchema, {
      method: "POST",
      body: JSON.stringify(taskSubmissionSchema.parse(input)),
    });
  }

  async reuseWorkflow(input: WorkflowReuse): Promise<Session> {
    return this.request("/v1/sessions", sessionSchema, {
      method: "POST",
      body: JSON.stringify({ reuseWorkflow: workflowReuseSchema.parse(input) }),
    });
  }

  async createSession(repoId?: string, externalChatId?: string): Promise<Session> {
    return this.request("/v1/sessions", sessionSchema, {
      method: "POST",
      body: JSON.stringify({
        repoId,
        ...(externalChatId ? { externalChatId } : {}),
      }),
    });
  }

  async submitPlan(sessionId: string, plan: PlanSpec): Promise<PlanSpec> {
    return this.request(`/v1/sessions/${sessionId}/plan/manual`, planSpecSchema, {
      method: "POST",
      body: JSON.stringify({ plan }),
    });
  }

  async resolveApproval(sessionId: string, approved: boolean, planSeq: number): Promise<Session> {
    return this.request(`/v1/sessions/${sessionId}/approval`, sessionSchema, {
      method: "POST",
      body: JSON.stringify({ approved, planSeq }),
    });
  }

  async applyPatch(sessionId: string, patch: string): Promise<ToolResult> {
    return this.request(`/v1/sessions/${sessionId}/tools/apply_patch`, toolResultSchema, {
      method: "POST",
      body: JSON.stringify({ patch }),
    });
  }

  async events(sessionId: string, afterSeq = 0): Promise<EventRecord[]> {
    const response = await this.fetch(`/v1/sessions/${sessionId}/events?afterSeq=${afterSeq}`);
    const value = (await response.json()) as unknown;
    return eventSchema.array().parse(value);
  }

  async act(sessionId: string, options?: ActRequest): Promise<MultiAgentResult> {
    return this.request(`/v1/sessions/${sessionId}/act`, multiAgentResultSchema, {
      method: "POST",
      ...(options ? { body: JSON.stringify(options) } : {}),
    });
  }

  async refinement(sessionId: string): Promise<RefinementReport | null> {
    return this.request(
      `/v1/sessions/${sessionId}/refinement`,
      refinementReportSchema.nullable(),
      {},
    );
  }

  async taskRoute(sessionId: string): Promise<TaskRoute> {
    return this.request(`/v1/sessions/${sessionId}/task-route`, taskRouteSchema, {});
  }

  async applyCodePatch(sessionId: string, input: ApplyPatchInput): Promise<MutationResult> {
    return this.request(`/v1/sessions/${sessionId}/code/apply-patch`, mutationResultSchema, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async astRewrite(sessionId: string, input: AstRewriteInput): Promise<MutationResult> {
    return this.request(`/v1/sessions/${sessionId}/code/ast-rewrite`, mutationResultSchema, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async lspCheck(sessionId: string, input: LspCheckInput): Promise<unknown> {
    return this.request(
      `/v1/sessions/${sessionId}/lsp/check`,
      { parse: (value: unknown) => value },
      { method: "POST", body: JSON.stringify(input) },
    );
  }

  async lspRefactor(sessionId: string, input: LspRefactorInput): Promise<unknown> {
    return this.request(
      `/v1/sessions/${sessionId}/lsp/refactor`,
      { parse: (value: unknown) => value },
      { method: "POST", body: JSON.stringify(input) },
    );
  }

  async terminalExec(sessionId: string, input: TermExecInput): Promise<TerminalResult> {
    return this.request(`/v1/sessions/${sessionId}/terminal/exec`, terminalResultSchema, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async terminalSession(sessionId: string, input: TermSessionInput): Promise<TerminalResult> {
    return this.request(`/v1/sessions/${sessionId}/terminal/session`, terminalResultSchema, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async plugins(): Promise<InstalledPlugin[]> {
    return this.request("/v1/plugins", installedPluginSchema.array(), {});
  }

  async skills(sessionId?: string): Promise<SkillCatalogEntry[]> {
    const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
    return this.request(`/v1/skills${query}`, skillCatalogEntrySchema.array(), {});
  }

  async activateSkill(name: string, sessionId?: string): Promise<ActivatedSkill> {
    return this.request("/v1/skills/activate", activatedSkillSchema, {
      method: "POST",
      body: JSON.stringify({
        name,
        ...(sessionId ? { sessionId } : {}),
      }),
    });
  }

  async prompts(): Promise<PromptCatalogEntry[]> {
    return this.request("/v1/prompts", promptCatalogEntrySchema.array(), {});
  }

  async activatePrompt(id: string): Promise<ActivatedPrompt> {
    return this.request("/v1/prompts/activate", activatedPromptSchema, {
      method: "POST",
      body: JSON.stringify({ id }),
    });
  }

  async steer(sessionId: string, content: string): Promise<SteeringMessage> {
    return this.request(`/v1/sessions/${sessionId}/steer`, steeringMessageSchema, {
      method: "POST",
      body: JSON.stringify({ content, sourceClient: "VSCODE" }),
    });
  }

  async controls(sessionId: string): Promise<SessionControlState> {
    return this.request(`/v1/sessions/${sessionId}/controls`, sessionControlStateSchema, {});
  }

  async pause(sessionId: string, reason?: string): Promise<SessionControlState> {
    return this.request(`/v1/sessions/${sessionId}/pause`, sessionControlStateSchema, {
      method: "POST",
      body: JSON.stringify(reason ? { reason } : {}),
    });
  }

  async continueSession(sessionId: string, profile?: ExecutionProfile): Promise<unknown> {
    return this.request(
      `/v1/sessions/${sessionId}/continue`,
      { parse: (value: unknown) => value },
      {
        method: "POST",
        body: JSON.stringify(profile ? { profile } : {}),
      },
    );
  }

  async stop(sessionId: string): Promise<unknown> {
    return this.request(
      `/v1/sessions/${sessionId}/stop`,
      { parse: (value: unknown) => value },
      { method: "POST" },
    );
  }

  async retry(
    sessionId: string,
    options?: { taskId?: string; bumpThinking?: boolean; execute?: boolean },
  ): Promise<unknown> {
    return this.request(
      `/v1/sessions/${sessionId}/retry`,
      { parse: (value: unknown) => value },
      {
        method: "POST",
        body: JSON.stringify(options ?? {}),
      },
    );
  }

  async answerNow(sessionId: string, note?: string): Promise<SessionControlState> {
    return this.request(`/v1/sessions/${sessionId}/answer-now`, sessionControlStateSchema, {
      method: "POST",
      body: JSON.stringify(note ? { note } : {}),
    });
  }

  async setThinkingLevel(sessionId: string, level: ThinkingLevel): Promise<SessionControlState> {
    return this.request(`/v1/sessions/${sessionId}/thinking`, sessionControlStateSchema, {
      method: "POST",
      body: JSON.stringify({ level }),
    });
  }

  async moreThinking(sessionId: string, note?: string): Promise<SessionControlState> {
    return this.request(`/v1/sessions/${sessionId}/thinking/more`, sessionControlStateSchema, {
      method: "POST",
      body: JSON.stringify(note ? { note } : {}),
    });
  }

  async setUltracode(
    sessionId: string,
    enabled = true,
    objective?: string,
  ): Promise<{ controls: SessionControlState; execution: MultiAgentResult | null }> {
    return this.request(
      `/v1/sessions/${sessionId}/ultracode`,
      {
        parse: (value: unknown) =>
          value as { controls: SessionControlState; execution: MultiAgentResult | null },
      },
      {
        method: "POST",
        body: JSON.stringify({ enabled, ...(objective ? { objective } : {}) }),
      },
    );
  }

  async queuePrompt(
    sessionId: string,
    content: string,
    sourceClient: "OPEN_WEBUI" | "WEB" | "VSCODE" | "SYSTEM" = "VSCODE",
  ): Promise<QueuedPrompt> {
    return this.request(`/v1/sessions/${sessionId}/queue`, queuedPromptSchema, {
      method: "POST",
      body: JSON.stringify({ content, sourceClient }),
    });
  }

  async listQueuedPrompts(sessionId: string): Promise<QueuedPrompt[]> {
    return this.request(`/v1/sessions/${sessionId}/queue`, queuedPromptSchema.array(), {});
  }

  async clearQueuedPrompts(sessionId: string): Promise<{ cleared: number }> {
    return this.request(
      `/v1/sessions/${sessionId}/queue`,
      { parse: (value: unknown) => value as { cleared: number } },
      { method: "DELETE" },
    );
  }

  async compact(sessionId: string): Promise<unknown> {
    return this.request(
      `/v1/sessions/${sessionId}/compact`,
      { parse: (value: unknown) => value },
      { method: "POST" },
    );
  }

  async restoreCheckpoint(sessionId: string, checkpointSha: string): Promise<Session> {
    return this.request(`/v1/sessions/${sessionId}/checkpoints/restore`, sessionSchema, {
      method: "POST",
      body: JSON.stringify({ checkpointSha }),
    });
  }

  async evolutionMetrics(): Promise<EvolutionMetrics> {
    return this.request("/v1/meta/metrics", evolutionMetricSchema, {});
  }

  async evolutionProposals(): Promise<EvolutionProposal[]> {
    return this.request("/v1/evolution/proposals", evolutionProposalSchema.array(), {});
  }

  private async request<T>(
    path: string,
    schema: { parse: (value: unknown) => T },
    init: RequestInit,
  ): Promise<T> {
    const response = await this.fetch(path, init);
    return schema.parse(await response.json());
  }

  private async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await this.fetchImplementation(`${this.baseUrl.replace(/\/$/, "")}${path}`, {
      ...init,
      redirect: "error",
      headers: {
        ...(init.body != null ? { "content-type": "application/json" } : {}),
        ...init.headers,
      },
    });
    if (!response.ok) {
      throw new Error(`scrapyard request failed with HTTP ${response.status}`);
    }
    return response;
  }
}

export type RpcEventHandler = (payload: unknown) => void;
export type RpcMethodHandler = (params: Record<string, unknown>) => Promise<unknown>;

export class ScrapyardRpcClient {
  private socket: RpcSocket | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    string | number,
    {
      resolve: (value: unknown) => void;
      reject: (reason: unknown) => void;
    }
  >();
  private readonly events = new Set<RpcEventHandler>();
  private readonly methods = new Map<string, RpcMethodHandler>();

  constructor(
    readonly websocketUrl: string,
    private readonly socketFactory: RpcSocketFactory = (url) => new WebSocket(url),
  ) {}

  async connect(): Promise<void> {
    if (this.socket && this.socket.readyState === 1) {
      return;
    }
    const socket = this.socketFactory(this.websocketUrl);
    this.socket = socket;
    socket.addEventListener(
      "close",
      () => {
        if (this.socket !== socket) return;
        this.socket = null;
        this.rejectPending();
      },
      { once: true },
    );
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("WebSocket failed")), {
        once: true,
      });
    });
    socket.addEventListener("message", (event) => {
      void this.receive(String(event.data ?? ""));
    });
  }

  onEvent(handler: RpcEventHandler): () => void {
    this.events.add(handler);
    return () => this.events.delete(handler);
  }

  registerMethod(method: string, handler: RpcMethodHandler): void {
    this.methods.set(method, handler);
  }

  async reuseWorkflow(input: WorkflowReuse): Promise<Session> {
    return sessionSchema.parse(
      await this.call("session.create", { reuseWorkflow: workflowReuseSchema.parse(input) }),
    );
  }

  async workflow(input: WorkflowRequest) {
    const board = workflowBoardSchema.parse(
      await this.call("workflow.board", workflowRequestSchema.parse(input)),
    );
    if (board.sessionId !== input.sessionId) throw new Error("流程與對話不符");
    return board;
  }
  async assemblyHistory(input: AssemblyQuery) {
    const page = assemblyHistorySchema.parse(
      await this.call("plugins.assembly", assemblyQuerySchema.parse(input)),
    );
    if (page.sessionId !== input.sessionId) throw new Error("組裝紀錄與對話不符。");
    return page;
  }

  async recipes(input: RecipeRequest) {
    const book = recipeBookSchema.parse(
      await this.call("plugins.recipes", recipeRequestSchema.parse(input)),
    );
    if (book.sessionId !== input.sessionId) throw new Error("配方與對話不符");
    return book;
  }

  async inspectPlugins(objective: string) {
    return pluginInspectionSchema.parse(await this.call("plugins.inspect", { objective }));
  }

  async taskCenter() {
    return taskCenterSchema.parse(await this.call("workspace.tasks", {}));
  }

  async call(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.socket?.readyState !== 1) {
      throw new Error("WebSocket is not connected");
    }
    const id = this.nextId++;
    const request: JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      params,
    };
    const promise = new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    this.socket.send(JSON.stringify(request));
    return promise;
  }

  close(): void {
    this.socket?.close();
    this.socket = null;
    this.rejectPending();
  }

  private rejectPending() {
    for (const call of this.pending.values()) call.reject(new Error("WebSocket disconnected"));
    this.pending.clear();
  }

  private async receive(raw: string): Promise<void> {
    const value: unknown = JSON.parse(raw);
    const response = jsonRpcResponseSchema.safeParse(value);
    if (response.success) {
      const pending = this.pending.get(response.data.id);
      if (pending) {
        this.pending.delete(response.data.id);
        if (response.data.error) {
          pending.reject(new Error(response.data.error.message));
        } else {
          pending.resolve(response.data.result);
        }
      }
      return;
    }
    if (value && typeof value === "object" && "event" in value && "payload" in value) {
      for (const handler of this.events) {
        handler(value);
      }
      return;
    }
    const request = value as Partial<JsonRpcRequest>;
    const handler =
      typeof request.method === "string" ? this.methods.get(request.method) : undefined;
    if (handler && (typeof request.id === "string" || typeof request.id === "number")) {
      let responseValue: JsonRpcResponse;
      try {
        responseValue = {
          jsonrpc: "2.0",
          id: request.id,
          result: await handler(request.params ?? {}),
        };
      } catch (error) {
        responseValue = {
          jsonrpc: "2.0",
          id: request.id,
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
      this.socket?.send(JSON.stringify(responseValue));
    }
  }
}
