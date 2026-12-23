import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, realpath } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type RpcSocket, ScrapyardRpcClient } from "@scrapyard/client";
import {
  type AgentActivityRow,
  audiences,
  chatLabels,
  compareRecipe,
  conversationHeading,
  describeRefinement,
  presentAgentActivity,
  presentAssemblyRound,
  presentImprovement,
  presentOutput,
  workflowState,
} from "@scrapyard/client/presentation";
import {
  type Audience,
  type ConversationListItem,
  checkpointDocumentsSchema,
  conversationCatalogChanged,
  conversationCatalogSchema,
  conversationListItemSchema,
  type DiagnosticEvent,
  eventTypeSchema,
  githubReviewSchema,
  ideCatalogSchema,
  ideQuerySchema,
  improvementChanged,
  improvementSchema,
  lspRefactorInputSchema,
  maxSessionTitleLength,
  multiAgentResultSchema,
  type OrganizeSessionRequest,
  organizeSessionRequestSchema,
  outputReportSchema,
  type ProjectProvider,
  refinementReportSchema,
  type SideChatSummary,
  sessionOrganizationSchema,
  sideChatKeySchema,
  sideChatSchema,
  type TaskRoute,
  type TaskStatus,
  taskRouteSchema,
} from "@scrapyard/protocol";
import { observerCode } from "@scrapyard/protocol/observer";
import * as vscode from "vscode";
import { WebSocket } from "ws";
import { ImprovementPanel, improvementText } from "./chat-improvement.js";
import { type ChatLine, ChatView } from "./chat-view.js";
import {
  connectionSuggestion,
  HarnessConnection,
  workspaceLink,
  workspaceOrigin,
} from "./connection.js";
import { localSnapshot } from "./local-bridge.js";
import { SessionList } from "./session-list.js";
import { SideChatPanels } from "./side-chat.js";

let rpc: ScrapyardRpcClient | null = null;
let sessionId: string | null = null;
const baseDocuments = new Map<string, string>();

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("Scrapyard Harness");
  const pluginReport = vscode.window.createOutputChannel("Scrapyard Agent Plugins");
  const connection = new HarnessConnection(context.secrets);
  let connecting: Promise<ScrapyardRpcClient> | undefined;
  let catalogRequested = false;
  let restoring = false;
  let needsAuthorization = false;
  let retryDelay = 1500;
  let selection = 0;
  let sideChats: SideChatSummary[] = [];
  let catalog: Promise<ConversationListItem[]> | undefined;
  function listSessions(): Promise<ConversationListItem[]> {
    if (catalog) return catalog;
    catalogRequested = true;
    const request: Promise<ConversationListItem[]> = ensureConnected().then(async (client) => {
      const result = await client.call("session.catalog", { includeSideChats: true });
      if (client !== rpc) return [];
      if (catalog !== request) return catalog ?? [];
      const parsed = Array.isArray(result)
        ? { sessions: conversationCatalogSchema.parse(result), sideChats: [] }
        : ideCatalogSchema.parse(result);
      sideChats = parsed.sideChats;
      const current = parsed.sessions.find((row) => row.id === sessionId);
      if (current && current.title !== conversationTitle) {
        conversationTitle = current.title;
        chat.update();
      }
      return parsed.sessions;
    });
    catalog = request;
    void request.catch(() => {
      if (catalog === request) catalog = undefined;
    });
    return request;
  }
  const sessions = new SessionList(
    listSessions,
    () => sessionId,
    (id) => sideChats.filter((t) => t.sessionId === id),
  );
  function refreshSessions() {
    catalog = undefined;
    sessions.refresh();
    // Keep the open chat title in sync even when the tree is collapsed.
    if (sessionId)
      void listSessions().catch(() => {
        if (!disposed) output.appendLine("無法更新對話清單。");
      });
  }
  async function organize(entry: unknown, action: OrganizeSessionRequest["action"]) {
    const { id } = conversationListItemSchema.parse(entry);
    const client = await ensureConnected();
    const row = (await listSessions()).find((item) => item.id === id);
    if (!row || client !== rpc) throw new Error("對話清單已變更，請重新選取對話。");
    let request: OrganizeSessionRequest;
    if (action === "rename") {
      const title = await vscode.window.showInputBox({
        title: chatLabels.rename,
        value: row.title,
        prompt: "留空可恢復自動標題",
        validateInput: (value) =>
          organizeSessionRequestSchema.safeParse({ action, title: value }).success
            ? undefined
            : `請輸入 ${maxSessionTitleLength} 字以內的單行標題`,
      });
      if (title === undefined) return;
      request = organizeSessionRequestSchema.parse({ action, title });
    } else request = { action };
    if (client !== rpc) throw new Error("連線已切換，請重新選取對話。");
    const before = catalog;
    const result = sessionOrganizationSchema.parse(
      await client.call("session.organize", { sessionId: row.id, ...request }),
    );
    if (result.sessionId !== row.id) throw new Error(`${chatLabels[action]}回傳的對話不符。`);
    if (client === rpc && before === catalog) refreshSessions();
  }
  const transcript = new Map<number, ChatLine>();
  let project = "";
  let advertisedWebUrl = "";
  let nodeFolder = "";
  let retryTimer: NodeJS.Timeout | undefined;
  let disposed = false;
  let progress = "";
  const readOutput = (value: unknown) =>
    value === undefined
      ? undefined
      : presentOutput(outputReportSchema.safeParse(value).data ?? null);
  let outputNotice: ReturnType<typeof presentOutput>;
  let conversationTitle = "";
  let tone = "neutral";
  let planPending = false;
  let paused = false;
  let pauseVersion = 0;
  let activeRoute: TaskRoute | null = null;
  function routeDisplay() {
    return {
      progress,
      tone,
      planPending,
      ...(planPending && activeRoute?.planSeq ? { planSeq: activeRoute.planSeq } : {}),
      agentActivity: taskRoute.activity,
    };
  }
  function clearRoute() {
    activeRoute = null;
    planPending = false;
    taskRoute.update(null);
  }
  function updateRoute(route: TaskRoute) {
    if (route.sessionId !== sessionId) return false;
    const previous = routeDisplay();
    activeRoute = route;
    const indicator = workflowState(paused ? "PAUSED" : route.status);
    const step = route.steps.find((item) => item.status === "IN_PROGRESS");
    progress = [workflowState(route.workflowMode).label, indicator.label, step?.title]
      .filter(Boolean)
      .join(" · ");
    tone = indicator.tone;
    planPending = route.status === "WAITING_APPROVAL";
    taskRoute.update(route);
    // Diagnostic events also carry the route. Do not resend the transcript
    // unless the visible status, pending decision or agent evidence changed.
    return !isDeepStrictEqual(previous, routeDisplay());
  }
  const approvals = new Map<string, { id: string; tool: string; summary: string }>();
  const diagnosticRows = new Map<number, DiagnosticEvent>();
  let diagnosticTimer: NodeJS.Timeout | undefined;
  function addDiagnostic(event: unknown) {
    if (!isRecord(event) || typeof event.seq !== "number" || typeof event.createdAt !== "number")
      return;
    const type = eventTypeSchema.safeParse(event.eventType);
    if (!type.success || type.data === "SESSION_CHAT") return;
    diagnosticRows.set(event.seq, {
      seq: event.seq,
      createdAt: event.createdAt,
      eventType: type.data,
      sourceClient: String(event.sourceClient),
    });
    if (diagnosticRows.size > 60) diagnosticRows.delete(Math.min(...diagnosticRows.keys()));
    if (!diagnosticTimer)
      diagnosticTimer = setTimeout(() => {
        diagnosticTimer = undefined;
        chat.updateDiagnostics();
      }, 200);
  }
  function sideClient(parent: string) {
    if (sessionId !== parent) throw new Error("請先切回原本的主對話，再繼續提問。");
    return requireSession();
  }
  const panels = new SideChatPanels(
    context.extensionUri,
    sideClient,
    (parent, answer): Promise<void> => chat.appendAnswer(parent, answer),
  );
  function startSide(sourceSeq: number, excerpt: string, question: string) {
    const source = transcript.get(sourceSeq);
    if (
      !sessionId ||
      !source ||
      source.failed ||
      (excerpt && (!source.assistant || !source.content.includes(excerpt)))
    )
      throw new Error("請先在主對話中選擇一則訊息。");
    if (excerpt.length > 4000) throw new Error("請選取 4,000 字以內的回覆。");
    panels.open(
      conversationHeading(conversationTitle || project || "主對話"),
      { sessionId, sideId: randomUUID(), sourceSeq, excerpt, turns: [] },
      question,
    );
  }
  function startLatestSide(question = "") {
    const latest = [...transcript.values()].reduce(
      (last, line) => (line.failed ? last : Math.max(last, line.seq)),
      0,
    );
    if (!latest) return vscode.window.showInformationMessage("請先傳送一則主對話訊息。");
    startSide(latest, "", question);
  }
  const chat = new ChatView(
    context.extensionUri,
    () => ({
      id: sessionId,
      project,
      title: conversationTitle ? conversationHeading(conversationTitle) : "",
      ...routeDisplay(),
      output: outputNotice,
      approvals: [...approvals.values()],
      lines: [...transcript.values()].sort((a, b) => a.seq - b.seq),
    }),
    async (id, content, messageId) => {
      await requireSession().call("session.chat", { sessionId: id, content, messageId });
    },
    () => [...diagnosticRows.values()].sort((a, b) => b.seq - a.seq),
    async (approval, approved, planSeq) => {
      await requireSession().call(approval ? "approval.respond" : "approval.resolve", {
        sessionId,
        approved,
        ...(approval ? { approvalId: approval } : { planSeq }),
      });
    },
    async () => {
      const editor = vscode.window.activeTextEditor;
      if (
        !nodeFolder ||
        !vscode.workspace.isTrusted ||
        !editor ||
        editor.document.uri.scheme !== "file" ||
        editor.selection.isEmpty
      )
        throw new Error("請在已連結的工作區選取程式碼。");
      const name = path.relative(nodeFolder, editor.document.uri.fsPath);
      if (
        !name ||
        name.startsWith("..") ||
        path.isAbsolute(name) ||
        name
          .split(path.sep)
          .some((p) =>
            /^(?:\.git|\.aws|\.ssh|\.gnupg|\.env(?:\..*)?|\.npmrc|\.pypirc|credentials(?:\.json)?|id_(?:rsa|ed25519))$|\.(?:key|pem)$/i.test(
              p,
            ),
          ) ||
        (await realpath(editor.document.uri.fsPath)) !== path.join(await realpath(nodeFolder), name)
      )
        throw new Error("僅可加入工作區內的一般程式檔案。");
      const text = editor.document.getText(editor.selection);
      if (text.length > 8000) throw new Error("請選取 8,000 字以內的程式碼。");
      const fence = "`".repeat(
        Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)),
      );
      return (
        name +
        " L" +
        (editor.selection.start.line + 1) +
        "–" +
        (editor.selection.end.line + 1) +
        "\n" +
        fence +
        editor.document.languageId +
        "\n" +
        text +
        "\n" +
        fence
      );
    },
    startSide,
  );
  function recordMessage(message: unknown) {
    if (
      !isRecord(message) ||
      message.sessionId !== sessionId ||
      message.eventType !== "SESSION_CHAT" ||
      !isRecord(message.payload) ||
      typeof message.seq !== "number"
    )
      return;
    if (!conversationTitle && message.payload.role === "user")
      conversationTitle = String(message.payload.content).slice(0, 90);
    const role =
      message.payload.role === "assistant"
        ? "Scrapyard"
        : message.sourceClient === "VSCODE"
          ? "你 · VS Code"
          : "你 · Web";
    const failed = message.payload.role === "assistant" && message.payload.failed === true;
    transcript.set(message.seq, {
      seq: message.seq,
      author: role,
      assistant: message.payload.role === "assistant",
      ...(failed ? { failed } : {}),
      content: failed ? chatLabels.failedReply : String(message.payload.content),
    });
  }
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 20);
  const progressItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 19);
  const progressReport = vscode.window.createOutputChannel("Scrapyard · Glimmer");
  const improvementPanel = new ImprovementPanel(context.extensionUri, progressReport);
  let hasProgress = false;
  let followProgress = false;
  function clearProgress() {
    if (!hasProgress) return;
    hasProgress = false;
    progressItem.hide();
    progressReport.clear();
    improvementPanel.update();
  }
  function showProgress(data: unknown) {
    const checked = improvementSchema.safeParse(data);
    if (!checked.success) {
      clearProgress();
      return;
    }
    hasProgress = true;
    followProgress = true;
    const view = presentImprovement(checked.data);
    progressItem.text = "$(pulse) " + view.title;
    progressItem.tooltip = [
      view.threads[0]?.title,
      view.threads[0]?.next,
      view.summary,
      view.checked,
      view.missing,
      ...view.workers.map((worker) => worker.title),
      "開啟自主改進進度",
    ]
      .filter(Boolean)
      .join("\n");
    progressItem.command = "scrapyard.improvement";
    progressItem.show();
    progressReport.replace(improvementText(view));
    improvementPanel.update(view);
  }
  const taskRoute = new TaskRouteProvider();
  status.command = "scrapyard.openChat";
  status.show();
  renderStatus(status, "disconnected");

  async function configureServer(suggested?: string) {
    const previous = connection.endpoint();
    if (!(await connection.configure(suggested))) return;
    ++selection;
    clearTimeout(retryTimer);
    clearTimeout(diagnosticTimer);
    diagnosticTimer = undefined;
    retryTimer = undefined;
    const old = rpc;
    rpc = null;
    clearProgress();
    catalog = undefined;
    old?.close();
    if (previous !== connection.endpoint()) {
      followProgress = false;
      improvementPanel.dispose();
      panels.dispose();
      sideChats = [];
      sessionId = null;
      nodeFolder = "";
      project = "";
      conversationTitle = "";
      progress = "";
      advertisedWebUrl = "";
      transcript.clear();
      outputNotice = undefined;
      approvals.clear();
      diagnosticRows.clear();
      clearRoute();
      chat.update();
      await context.workspaceState.update("scrapyard.conversation", undefined);
      await vscode.commands.executeCommand("setContext", "scrapyard.hasConversation", false);
    }
    if (sessionId) await attachToSession(sessionId, false);
    else await ensureConnected();
    refreshSessions();
    await vscode.commands.executeCommand("scrapyard.sessions.focus");
  }

  async function ensureConnected(): Promise<ScrapyardRpcClient> {
    if (connecting) return connecting;
    if (rpc) return rpc;
    connecting = connect();
    try {
      return await connecting;
    } finally {
      connecting = undefined;
    }
  }

  async function connect(): Promise<ScrapyardRpcClient> {
    const rawUrl = connection.endpoint();
    const apiToken = await connection.token(rawUrl);
    const ca = await connection.certificate(rawUrl);
    needsAuthorization = false;
    const client = new ScrapyardRpcClient(rawUrl, (url) => {
      const socket = new WebSocket(url, {
        ...(ca ? { ca } : {}),
        headers: apiToken ? { authorization: `Bearer ${apiToken}` } : {},
      });
      socket.once("error", (error) => {
        if (rpc === client && /Unexpected server response: (401|403)\b/.test(error.message))
          needsAuthorization = true;
      });
      socket.once("close", () => {
        if (disposed || rpc !== client) return;
        rpc = null;
        clearProgress();
        clearRoute();
        catalog = undefined;
        nodeFolder = "";
        progress = needsAuthorization
          ? "請執行 Scrapyard: Connect to Harness 完成授權"
          : "連線中斷，正在重新連線";
        chat.update();
        renderStatus(status, "disconnected");
        scheduleReconnect();
      });
      return socket as unknown as RpcSocket;
    });
    rpc = client;
    registerNodeCapabilities(rpc);
    rpc.onEvent((event) => {
      if (rpc !== client) return;
      if (isRecord(event) && event.event === improvementChanged) {
        showProgress(event.payload);
        return;
      }
      if (isRecord(event) && event.event === conversationCatalogChanged) {
        refreshSessions();
        return;
      }

      if (
        !isRecord(event) ||
        !isRecord(event.payload) ||
        !isRecord(event.payload.event) ||
        event.payload.event.sessionId !== sessionId
      )
        return;
      const incoming = event.payload.event;
      addDiagnostic(incoming);
      const route = taskRouteSchema.safeParse(event.payload.taskRoute);
      if (incoming.eventType === "SESSION_PAUSED" || incoming.eventType === "SESSION_RESUMED") {
        ++pauseVersion;
        paused = incoming.eventType === "SESSION_PAUSED";
      }
      const routeChanged = route.success && updateRoute(route.data);
      const data = isRecord(incoming.payload) ? incoming.payload : {};
      if (incoming.eventType === "SESSION_REPOSITORY_ATTACHED") project = String(data.repoId);
      if (incoming.eventType === "APPROVAL_REQUESTED" && typeof data.approvalId === "string")
        approvals.set(data.approvalId, {
          id: data.approvalId,
          summary: String(data.summary),
          tool: String(data.tool),
        });
      if (incoming.eventType === "APPROVAL_RESOLVED") approvals.delete(String(data.approvalId));
      if (incoming.eventType === "SESSION_CHAT") recordMessage(incoming);
      if (data.output !== undefined) outputNotice = readOutput(data.output);
      if (
        routeChanged ||
        data.output !== undefined ||
        [
          "SESSION_CHAT",
          "SESSION_REPOSITORY_ATTACHED",
          "APPROVAL_REQUESTED",
          "APPROVAL_RESOLVED",
        ].includes(String(incoming.eventType))
      )
        chat.update();
    });
    try {
      await client.connect();
      // An open progress report may be the only visible surface. The task
      // request renews the live subscription even with the tree collapsed.
      if (followProgress && rpc === client) await client.taskCenter();
      retryDelay = 1500;
    } catch (error) {
      client.close();
      if (rpc === client) rpc = null;
      if (needsAuthorization) throw new Error("請執行 Scrapyard: Connect to Harness 完成授權。");
      scheduleReconnect();
      throw error;
    }
    return client;
  }

  function scheduleReconnect() {
    if (
      disposed ||
      needsAuthorization ||
      (!sessionId && !catalogRequested && !restoring && !followProgress) ||
      retryTimer
    )
      return;
    const delay = retryDelay;
    retryDelay = Math.min(30000, delay * 2);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (disposed) return;
      const resume = sessionId
        ? attachToSession(sessionId, false)
        : restoring
          ? restoreConversation()
          : ensureConnected();
      void resume.then(refreshSessions).catch(() => scheduleReconnect());
    }, delay);
  }

  async function attachToSession(targetSessionId: string, focus = true): Promise<void> {
    const request = ++selection;
    if (sessionId && targetSessionId !== sessionId) {
      rpc?.close();
      rpc = null;
    }
    const client = await ensureConnected();
    if (request !== selection || client !== rpc) return;
    if (sessionId !== targetSessionId) {
      sessionId = targetSessionId;
      transcript.clear();
      outputNotice = undefined;
      diagnosticRows.clear();
      approvals.clear();
      paused = false;
      project = "";
      conversationTitle = "";
      progress = "";
      clearRoute();
      chat.update();
    }
    const overview = await client.call("session.list", {});
    if (request !== selection || client !== rpc) return;
    advertisedWebUrl =
      isRecord(overview) && typeof overview.webUrl === "string" ? overview.webUrl : "";
    const selected =
      isRecord(overview) && Array.isArray(overview.sessions)
        ? overview.sessions.find((s) => s.id === targetSessionId)
        : undefined;
    conversationTitle = String(selected?.title || selected?.plan?.objective || "");
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const isNode = !!folder && vscode.workspace.isTrusted && selected?.worktreePath === folder;
    nodeFolder = isNode ? folder : "";
    if (isNode)
      await client.call("node.register", {
        nodeId: vscode.env.machineId + ":" + vscode.env.sessionId,
        sessionId,
      });
    const attached = await client.call("session.attach", {
      sessionId,
      role: isNode ? "node" : "viewer",
      view: "conversation",
    });
    if (request !== selection || client !== rpc) return;
    if (isRecord(attached) && isRecord(attached.session))
      project = String(attached.session.repoId || "");
    outputNotice = isRecord(attached) ? readOutput(attached.output) : undefined;
    if (isRecord(attached) && Array.isArray(attached.messages)) {
      for (const message of attached.messages) recordMessage(message);
      chat.update();
    }
    if (isRecord(attached)) {
      if (Array.isArray(attached.diagnostics))
        for (const event of attached.diagnostics) addDiagnostic(event);
      approvals.clear();
      if (Array.isArray(attached.pendingApprovals))
        for (const a of attached.pendingApprovals)
          if (isRecord(a) && typeof a.id === "string")
            approvals.set(a.id, { id: a.id, summary: String(a.summary), tool: String(a.tool) });
    }
    const parsed = taskRouteSchema.safeParse(isRecord(attached) ? attached.taskRoute : undefined);
    if (parsed.success && parsed.data.sessionId === targetSessionId) {
      updateRoute(parsed.data);
      const version = pauseVersion;
      const controls = await client.call("session.controls", { sessionId: targetSessionId });
      if (request !== selection || client !== rpc) return;
      if (version === pauseVersion && isRecord(controls) && activeRoute) {
        paused = controls.paused === true;
        updateRoute(activeRoute);
      }
    } else clearRoute();
    chat.update();
    await context.workspaceState.update("scrapyard.conversation", targetSessionId);
    refreshSessions();
    await vscode.commands.executeCommand("setContext", "scrapyard.hasConversation", true);
    if (focus) await vscode.commands.executeCommand("scrapyard.chat.focus");
    renderStatus(status, sessionId);
  }

  async function reviewProject(code: string, provider: ProjectProvider) {
    const host = provider === "gitlab" ? "GitLab" : "GitHub";
    if (!vscode.workspace.isTrusted || !/^[A-F0-9]{12}$/.test(code))
      throw new Error("請從可信任的視窗核對 " + host + " 操作代碼。");
    const client = await ensureConnected();
    const request = githubReviewSchema.parse(
      await client.call("project.github.review", { code, provider }),
    );
    if ((request.provider ?? "github") !== provider) throw new Error("核准平台與連結不符。");
    const publish = request.action === "publish";
    const text = publish
      ? "發布到 " + host + " · " + (request.visibility === "public" ? "所有人可見" : "私人")
      : "允許讀取 " + host + " 儲存庫？";
    const detail = publish
      ? [
          request.repoId + " @ " + request.sha,
          provider + ".com/" + request.destination + " · " + request.count + " 個檔案",
          "只建立新的儲存庫。核准後仍須回到網頁確認送出。",
        ].join("\n")
      : "允許這個瀏覽器在 15 分鐘內列出並複製 " +
        request.owner +
        " 可讀取的專案，包含私人專案。匯入後，共用工作區的使用者也能存取。此核准不包含發布。";
    const approve = publish
      ? request.visibility === "public"
        ? "核准公開發布"
        : "核准私人發布"
      : "核准讀取";
    const answer = await vscode.window.showWarningMessage(
      text,
      { modal: true, detail: "核對網頁代碼 " + code + " 與目前伺服器。\n" + detail },
      approve,
      "拒絕",
    );
    if (client !== rpc || !vscode.workspace.isTrusted) throw new Error("連線已切換，請重新核對。");
    await client.call("project.github.decide", { code, provider, approved: answer === approve });
    void vscode.window.showInformationMessage(
      answer === approve
        ? "已核准 " + host + "，請回到儲存庫管理繼續。"
        : "已拒絕 " + host + " 操作。",
    );
  }

  async function approveBrowser(code: string) {
    if (!vscode.workspace.isTrusted) throw new Error("請在可信任的 VS Code 視窗核准瀏覽器。");
    const client = await ensureConnected();
    await client.call("web.pair.approve", { code });
    void vscode.window.showInformationMessage("瀏覽器已核准，對話將自動開啟。");
  }

  async function openWorkspace(
    id: string,
    builder: "recipes" | "workflow" | "promote" | undefined = undefined,
  ) {
    const config = vscode.workspace.getConfiguration("scrapyard");
    const origin = workspaceOrigin(
      connection.endpoint(),
      advertisedWebUrl,
      config.get<string>("webUrl"),
    );
    await vscode.env.openExternal(vscode.Uri.parse(workspaceLink(origin, id, builder)));
  }
  async function planGuidance() {
    const id = sessionId,
      version = selection;
    if (!id || !project) {
      void vscode.window.showInformationMessage("請先選擇已加入專案的對話。");
      return;
    }
    const client = await ensureConnected();
    const attached = () => version === selection && client === rpc && id === sessionId;
    if (!attached()) return;
    const board = await client.workflow({ action: "read", sessionId: id });
    if (!attached()) return;
    const choices = board.nodes.map((node, index) => {
      const active = board.notes.filter((n) => n.taskId === node.id && !n.withdrawn);
      return {
        label: String(index + 1).padStart(2, "0") + " · " + node.title,
        description:
          (node.gate.held ? "已暫緩" : workflowState(node.status).label) +
          " · " +
          active.length +
          " 筆",
        detail:
          node.verification +
          " · " +
          (node.status === "PENDING" || node.status === "BLOCKED"
            ? node.attempt
              ? "只交給第 " + (node.attempt + 1) + " 次派工"
              : "預排指引"
            : "在 Web 檢視交付紀錄"),
        id: node.id,
      };
    });
    choices.push({
      label: "在 Web 開啟流程圖",
      description: "",
      detail: "檢查前置任務、編輯和撤回指引",
      id: "",
    });
    const picked = await vscode.window.showQuickPick(choices, {
      title: "工作流程 · " + project,
      placeHolder: "選擇尚未派工的節點",
    });
    if (!picked || !attached()) return;
    const node = board.nodes.find((n) => n.id === picked.id);
    if (!node || (node.status !== "PENDING" && node.status !== "BLOCKED"))
      return openWorkspace(id, "workflow");
    if (!vscode.workspace.isTrusted) throw new Error("請從可信任的 VS Code 視窗新增指引。");
    const recipient = await vscode.window.showQuickPick(
      Object.entries(audiences).map(([key, label]) => ({ label, audience: key as Audience })),
      { title: node.title, placeHolder: "交付對象" },
    );
    if (!recipient || !attached()) return;
    const text = (
      await vscode.window.showInputBox({
        title: node.title + " → " + recipient.label,
        prompt: node.attempt
          ? "只交給第 " + (node.attempt + 1) + " 次派工。送出不會自動重試。"
          : "送出後可在流程圖中調整，派工時鎖定。請勿填入機密。",
        validateInput: (value) =>
          value.trim() && value.trim().length <= 800 ? undefined : "請輸入 1 至 800 字",
      })
    )?.trim();
    if (!text || !attached() || !vscode.workspace.isTrusted) return;
    const noteId = randomUUID();
    try {
      const result = await client.workflow({
        action: "add",
        sessionId: id,
        planSeq: board.planSeq,
        taskId: node.id,
        audience: recipient.audience,
        ...(node.attempt ? { retryFor: node.attempt + 1 } : {}),
        id: noteId,
        text,
      });
      if (!attached()) return;
      if (!result.notes.some((n) => n.id === noteId && n.text === text))
        throw new Error("Missing acknowledgement");
      void vscode.window.showInformationMessage("已保存 · " + node.title + " → " + recipient.label);
    } catch {
      if (!attached()) return;
      const action = await vscode.window.showWarningMessage(
        "無法確認送出結果。請先核對流程圖。",
        "開啟流程圖",
        "複製草稿",
      );
      if (!attached()) return;
      if (action === "開啟流程圖") await openWorkspace(id, "workflow");
      if (action === "複製草稿") await vscode.env.clipboard.writeText(text);
    }
  }

  async function chooseRecipe() {
    const id = sessionId;
    if (!id || !project) {
      void vscode.window.showInformationMessage("請先選擇已加入專案的對話。");
      return;
    }
    const version = selection;
    const client = await ensureConnected();
    const attached = () => version === selection && client === rpc && id === sessionId;
    if (!attached()) return;
    const book = await client.recipes({ action: "list", sessionId: id });
    if (!attached()) return;
    const options = book.items
      .filter((r) => r.catalog === book.catalog)
      .map((item) => {
        const delta = compareRecipe(book, item.spec);
        return {
          label: item.title,
          description: delta.changes.length ? delta.changes.length + " 項變更" : "與目前相同",
          detail: delta.changes.join(" · "),
          id: item.id,
        };
      });
    options.push({
      label: "在 Web 管理配方",
      description: "Agent Builder",
      detail: "儲存新組合、檢視過期配方，或比較角色權限",
      id: "",
    });
    const picked = await vscode.window.showQuickPick(options, {
      title: "Agent 配方 · " + project,
      placeHolder: "選擇要比較的配方，確認後才會套用",
    });
    if (!picked || !attached()) return;
    if (!picked.id) return openWorkspace(id, "recipes");
    const item = book.items.find((r) => r.id === picked.id);
    if (!item) return;
    const { changes, roles } = compareRecipe(book, item.spec);
    if (!changes.length) {
      void vscode.window.showInformationMessage("配方與目前對話相同。");
      return;
    }
    if (!vscode.workspace.isTrusted) throw new Error("請從可信任的 VS Code 視窗套用配方。");
    const counts = roles.map((r) => r.name + " " + r.before + " → " + r.after).join(" · ");
    const ok = await vscode.window.showWarningMessage(
      "將「" + item.title + "」套用至 " + project + " · " + id.slice(0, 8) + "？",
      {
        modal: true,
        detail: [
          ...changes,
          "角色可用工具",
          counts,
          "變更只影響這個對話。重新啟用工具仍需原有核准。",
        ].join("\n"),
      },
      "套用配方",
    );
    if (ok !== "套用配方" || !attached() || !vscode.workspace.isTrusted) return;
    const saved = await client.recipes({
      action: "apply",
      sessionId: id,
      id: item.id,
      revision: book.revision,
      approved: true,
    });
    if (!attached()) return;
    if (compareRecipe(saved, item.spec).changes.length)
      throw new Error("配方狀態已變更，請重新檢視。");
    void vscode.window.showInformationMessage("已套用「" + item.title + "」。");
  }

  context.subscriptions.push(
    sessions,
    panels,
    pluginReport,
    vscode.commands.registerCommand("scrapyard.assemblyHistory", async () => {
      const id = sessionId;
      if (!id) {
        void vscode.window.showInformationMessage("請先選擇對話。");
        return;
      }
      const version = selection;
      const client = await ensureConnected();
      const attached = () => id === sessionId && version === selection && client === rpc;
      let before: number | null = null;
      while (attached()) {
        const page = await client.assemblyHistory({ sessionId: id, ...(before ? { before } : {}) });
        if (!attached()) return;
        if (!page.rounds.length) {
          void vscode.window.showInformationMessage("這個對話尚無組裝紀錄。");
          return;
        }
        const options = page.rounds.map((round) => {
          const view = presentAssemblyRound(round);
          return {
            label: view.title,
            description: view.version,
            detail: view.countsText + " · " + view.verdict,
            seq: round.seq,
          };
        });
        if (page.before) options.push({ label: "更早的回合", description: "", detail: "", seq: 0 });
        const pick = await vscode.window.showQuickPick(options, {
          title: "Agent 組裝紀錄 · " + id.slice(0, 8),
          placeHolder: "選擇回合，檢視送模工具、撤權與執行結果",
          matchOnDescription: true,
        });
        if (!pick || !attached()) return;
        if (!pick.seq && page.before) {
          before = page.before;
          continue;
        }
        const round = page.rounds.find((r) => r.seq === pick.seq);
        if (!round) return;
        const view = presentAssemblyRound(round);
        pluginReport.replace(
          [
            view.title,
            view.version,
            round.agentRunId,
            view.verdict,
            view.countsText,
            ...view.rows.map((r) => r.name + " · " + r.details),
          ].join("\n"),
        );
        pluginReport.show(true);
        return;
      }
    }),
    vscode.commands.registerCommand("scrapyard.inspectPlugins", async () => {
      const objective = await vscode.window.showInputBox({
        title: "檢查外掛與工具權限",
        prompt:
          "輸入要預覽的任務，或直接按 Enter 查看預設路由。內容只送至 Harness 伺服器，不呼叫模型或執行工具。",
        placeHolder: "例如，用 MCP 搜尋工具",
        validateInput: (value) => (value.length > 2000 ? "最多 2,000 字" : undefined),
      });
      if (objective === undefined) return;
      const client = await ensureConnected();
      const report = await client.inspectPlugins(objective);
      if (client !== rpc) return;
      const lines = [
        "伺服器外掛與工具權限",
        report.plugins.length +
          " 個外掛 · " +
          report.tools.filter((t) => t.registered).length +
          " 個已註冊工具 · " +
          report.issues.length +
          " 項契約問題",
        "預覽採用伺服器角色與一般任務路由。專案覆寫、子目標、試驗與實際執行核准另行判斷。",
        ...report.issues.map(
          (issue) => "! " + issue.code + "  " + issue.target + "  " + (issue.owner ?? ""),
        ),
      ];
      for (const a of report.agents) {
        lines.push(
          "",
          "[" +
            a.name +
            "] " +
            a.role +
            " · 本次選中 " +
            a.selected.length +
            " / 角色可用 " +
            a.eligible.length,
          "  選中  " + (a.selected.join(", ") || "無"),
          "  未選  " + (a.eligible.filter((n) => !a.selected.includes(n)).join(", ") || "無"),
          ...a.blocked.map((b) => "  阻擋  " + b.name + " (" + b.reason + ")"),
        );
      }
      lines.push("", "已安裝外掛");
      for (const p of report.plugins) {
        lines.push(
          p.name + " " + (p.version ?? "") + " · " + p.skills + " Skills · " + p.mcp + " MCP",
          ...report.tools
            .filter((t) => t.owners.includes(p.name))
            .map(
              (t) =>
                "  " +
                t.name +
                " · " +
                (t.registered ? (t.readOnly ? "唯讀" : "可變更") : "未註冊"),
            ),
        );
      }
      pluginReport.replace(lines.join("\n"));
      pluginReport.show(true);
    }),
    vscode.commands.registerCommand("scrapyard.newSideChat", () => startLatestSide()),
    vscode.commands.registerCommand("scrapyard.askSideChat", () => chat.askSelection()),
    vscode.commands.registerCommand(
      "scrapyard.openSideChat",
      async (parent: unknown, sideId: unknown) => {
        const key = sideChatKeySchema.parse({ sessionId: parent, sideId });
        if (key.sessionId !== sessionId) await attachToSession(key.sessionId, false);
        const client = sideClient(key.sessionId);
        const thread = sideChatSchema.parse(await client.call("session.sideChat.get", key));
        if (
          client === rpc &&
          sessionId === key.sessionId &&
          thread.sideId === key.sideId &&
          thread.sessionId === key.sessionId
        )
          panels.open(conversationHeading(conversationTitle || project || "主對話"), thread);
      },
    ),
    vscode.window.registerTreeDataProvider("scrapyard.sessions", sessions),
    vscode.window.registerUriHandler({
      async handleUri(uri) {
        if (uri.path === "/connect") {
          if (uri.fragment) throw new Error("連線連結無效");
          await configureServer(connectionSuggestion(uri.query));
          return;
        }
        if (uri.path === "/review-github" || uri.path === "/review-gitlab") {
          const params = new URLSearchParams(uri.query);
          if (uri.fragment || params.size !== 1) throw new Error("核准連結無效。");
          await reviewProject(
            params.get("code") ?? "",
            uri.path === "/review-gitlab" ? "gitlab" : "github",
          );
          return;
        }
        if (uri.path !== "/approve-browser") return;
        const code = new URLSearchParams(uri.query).get("code");
        if (!code || !/^[0-9A-F]{10}$/.test(code)) throw new Error("配對碼無效");
        const answer = await vscode.window.showInformationMessage(
          `核准瀏覽器 ${code}？`,
          {
            modal: true,
            detail: `請核對瀏覽器顯示的代碼。這個裝置將可以使用 ${connection.endpoint()} 的共用工作區。`,
          },
          "核准",
        );
        if (answer === "核准") await approveBrowser(code);
      },
    }),
    vscode.commands.registerCommand("scrapyard.refreshSessions", refreshSessions),
    vscode.commands.registerCommand("scrapyard.showArchivedSessions", () =>
      sessions.showArchived(true),
    ),
    vscode.commands.registerCommand("scrapyard.showActiveSessions", () =>
      sessions.showArchived(false),
    ),
    vscode.commands.registerCommand("scrapyard.renameSession", (row) => organize(row, "rename")),
    vscode.commands.registerCommand("scrapyard.archiveSession", (row) => organize(row, "archive")),
    vscode.commands.registerCommand("scrapyard.restoreSession", (row) => organize(row, "restore")),
    vscode.commands.registerCommand("scrapyard.connect", () => configureServer()),
    output,
    {
      dispose() {
        disposed = true;
        clearTimeout(diagnosticTimer);
        clearTimeout(retryTimer);
      },
    },
    vscode.window.registerWebviewViewProvider("scrapyard.chat", chat, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    status,
    progressItem,
    progressReport,
    improvementPanel,
    vscode.commands.registerCommand("scrapyard.improvement", async () => {
      const client = await ensureConnected();
      const snapshot = await client.taskCenter();
      if (client !== rpc) return;
      if (!snapshot.improvement) {
        clearProgress();
        void vscode.window.showInformationMessage("此服務沒有設定 Glimmer 自主改進進度。");
        return;
      }
      showProgress(snapshot.improvement);
      improvementPanel.show();
    }),
    taskRoute,
    vscode.window.registerTreeDataProvider("scrapyard.taskRoute", taskRoute),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (!rpc || !sessionId || !nodeFolder) {
        return;
      }
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const relative = root ? path.relative(root, document.uri.fsPath) : document.uri.fsPath;
      if (relative.startsWith("..")) {
        return;
      }
      void rpc
        .call("node.activity", {
          sessionId,
          kind: "file_saved",
          detail: relative,
        })
        .catch(() => undefined);
    }),
    vscode.commands.registerCommand("scrapyard.reviewGithubProject", async () => {
      const host = await vscode.window.showQuickPick(["GitHub", "GitLab"], {
        title: "選擇核准平台",
      });
      if (!host) return;
      const code = await vscode.window.showInputBox({
        prompt: "輸入儲存庫管理顯示的 12 位 " + host + " 操作代碼",
      });
      if (code)
        await reviewProject(code.trim().toUpperCase(), host === "GitLab" ? "gitlab" : "github");
    }),
    vscode.commands.registerCommand("scrapyard.approveWebBrowser", async () => {
      const code = await vscode.window.showInputBox({
        title: "Scrapyard · 核准瀏覽器或唯讀面板",
        prompt: "輸入瀏覽器配對碼或 Orca 顯示的 VIEW- 配對碼",
      });
      if (!code?.trim()) return;
      const normalized = code.trim().toUpperCase();
      if (observerCode.test(normalized)) {
        if (!vscode.workspace.isTrusted) throw new Error("請在可信任的視窗核准唯讀配對。");
        const client = await ensureConnected();
        const answer = await vscode.window.showInformationMessage(
          "核准唯讀面板 " + normalized + "？",
          {
            modal: true,
            detail:
              "允許此裝置查看所有未封存專案對話的儲存庫名稱、對話 ID、更新時間與進度 24 小時。無法讀取訊息、核准或執行任務。",
          },
          "核准",
        );
        if (answer === "核准") {
          await client.call("observer.pair.approve", { code: normalized });
          void vscode.window.showInformationMessage("已核准唯讀面板，請回到 Orca 完成配對。");
        }
        return;
      }
      await approveBrowser(normalized);
    }),
    vscode.commands.registerCommand("scrapyard.sendSessionMessage", async () => {
      const client = requireSession();
      const content = await vscode.window.showInputBox({
        title: "Message the current Scrapyard project session",
      });
      if (!content?.trim() || client !== rpc) return;
      if (/^\/btw(?:\s|$)/i.test(content.trim()))
        return startLatestSide(content.trim().slice(4).trim());

      await client.call("session.chat", {
        sessionId,
        content,
        messageId: randomUUID(),
      });
    }),
    vscode.commands.registerCommand("scrapyard.openWebWorkspace", async () => {
      if (!sessionId) {
        void vscode.window.showInformationMessage("Attach to a Scrapyard session first.");
        return;
      }
      await openWorkspace(sessionId);
    }),
    vscode.commands.registerCommand("scrapyard.workflow", planGuidance),
    vscode.commands.registerCommand("scrapyard.agentRecipes", chooseRecipe),
    vscode.commands.registerCommand("scrapyard.taskCenter", async () => {
      const client = await ensureConnected();
      const { tasks } = await client.taskCenter();
      if (client !== rpc) return;
      if (!tasks.length) {
        void vscode.window.showInformationMessage("目前沒有專案任務。");
        return;
      }
      const items = tasks.map((t) => ({
        label: t.title,
        description: [
          t.archived ? chatLabels.archived : "",
          t.projectName,
          t.repoId,
          workflowState(t.state).label,
          t.total ? t.done + "/" + t.total + " 步" : "",
          t.decisions ? t.decisions + " 項待核准" : "",
        ]
          .filter(Boolean)
          .join(" · "),
        detail: [t.workId ? "工作 " + t.workId.slice(0, 8) : "", t.step, t.id.slice(0, 8)]
          .filter(Boolean)
          .join(" · "),
        sessionId: t.id,
      }));
      const picked = await vscode.window.showQuickPick(items, {
        title: chatLabels.taskCenter,
        placeHolder: "搜尋專案、任務或狀態，開啟原對話",
        matchOnDescription: true,
        matchOnDetail: true,
      });
      if (picked && client === rpc) await attachToSession(picked.sessionId);
    }),
    vscode.commands.registerCommand("scrapyard.attachSession", async (id?: unknown) => {
      if (typeof id === "string") {
        await attachToSession(id);
        return;
      }
      const client = await ensureConnected();
      const listed = await client.call("session.list", {});
      const sessions =
        isRecord(listed) && Array.isArray(listed.sessions) ? listed.sessions.filter(isRecord) : [];
      const items: (vscode.QuickPickItem & { sessionId?: string })[] = sessions.map((item) => ({
        label: String(item.title || item.repoId || "一般對話"),
        detail: [item.repoId || "尚未加入專案", item.archived ? chatLabels.archived : ""]
          .filter(Boolean)
          .join(" · "),
        description: String(item.id ?? ""),
        sessionId: String(item.id ?? ""),
      }));
      items.push({ label: "$(edit) Paste session UUID manually...", description: "" });
      const picked = await vscode.window.showQuickPick(items, {
        title: "Attach to Scrapyard session",
      });
      if (!picked) {
        return;
      }
      const chosenId =
        picked.sessionId ??
        (await vscode.window.showInputBox({
          title: "Scrapyard session",
          prompt: "Paste the server session UUID",
          ignoreFocusOut: true,
        }));
      if (!chosenId) {
        return;
      }
      await attachToSession(chosenId);
    }),
    vscode.commands.registerCommand("scrapyard.openChat", async (target?: unknown) => {
      await vscode.commands.executeCommand("scrapyard.chat.focus");
      if (
        isRecord(target) &&
        sessionId &&
        target.sessionId === sessionId &&
        typeof target.runId === "string"
      )
        chat.revealAgent(sessionId, target.runId);
    }),
    vscode.commands.registerCommand("scrapyard.newChat", async () => {
      const client = await ensureConnected();
      const created = await client.call("session.create", {});
      if (!isRecord(created) || typeof created.id !== "string")
        throw new Error("Missing conversation ID");
      await attachToSession(created.id);
    }),
    vscode.commands.registerCommand("scrapyard.promoteChat", async () => {
      if (!sessionId || project) {
        void vscode.window.showInformationMessage("請先開啟尚未連結儲存庫的一般對話。");
        return;
      }
      await openWorkspace(sessionId, "promote");
    }),
    vscode.commands.registerCommand("scrapyard.chooseProject", async () => {
      if (!sessionId) throw new Error("請先開啟對話");
      if (project) {
        void vscode.window.showInformationMessage("目前專案 · " + project);
        return;
      }
      const id = sessionId,
        client = requireSession(),
        repoId = await pickRepository(client);
      if (!repoId || sessionId !== id) return;
      await client.call("session.repository", { sessionId: id, repoId });
      project = repoId;
      chat.update();
    }),
    vscode.commands.registerCommand("scrapyard.createSession", async () => {
      const client = await ensureConnected(),
        repoId = await pickRepository(client);
      if (!repoId) return;
      const created = await client.call("session.create", { repoId });
      if (!isRecord(created) || typeof created.id !== "string")
        throw new Error("Missing session ID");
      await attachToSession(created.id);
    }),
    vscode.commands.registerCommand("scrapyard.planSession", async () => {
      const client = requireSession();
      const objective = await vscode.window.showInputBox({
        title: "Generate PlanSpec",
        prompt: "Describe the coding objective for this session",
        ignoreFocusOut: true,
      });
      if (!objective) {
        return;
      }
      const plan = await client.call("session.plan", { sessionId, objective });
      output.appendLine(`PlanSpec: ${JSON.stringify(plan)}`);
      void vscode.window.showInformationMessage("PlanSpec generated and awaiting approval.");
    }),
    vscode.commands.registerCommand("scrapyard.actSession", async () => {
      const client = requireSession();
      const result = await client.call("session.act", { sessionId });
      output.appendLine(`ACT result: ${JSON.stringify(result)}`);
      void vscode.window.showInformationMessage("Scrapyard ACT execution finished.");
    }),
    vscode.commands.registerCommand("scrapyard.showRefinement", async () => {
      const client = requireSession(),
        id = sessionId;
      const report = refinementReportSchema
        .nullable()
        .parse(await client.call("session.refinement", { sessionId: id }));
      if (client !== rpc || id !== sessionId) return;
      if (!report) {
        vscode.window.setStatusBarMessage("這段對話尚無 Harness² 比較紀錄", 3500);
        return;
      }
      const view = describeRefinement(report);
      output.appendLine(
        [
          view.title,
          view.usage,
          ...view.rows.map((row) => [row.phase, row.outcome, row.details].join(" · ")),
          view.status,
          view.comparison,
          view.transfer,
        ]
          .filter(Boolean)
          .join("\n"),
      );
      output.show(true);
    }),
    vscode.commands.registerCommand("scrapyard.harness2", async () => {
      const client = requireSession();
      const id = sessionId;
      const choice = await vscode.window.showQuickPick(
        [
          { label: "單輪比較", description: "每個任務執行 4 次", mode: "sequential", k: 1 },
          { label: "循序改進", description: "每個任務分兩輪執行 8 次", mode: "sequential", k: 2 },
          {
            label: "平行比較",
            description: "每個任務執行 8 次，同時最多 2 次",
            mode: "parallel",
            k: 2,
          },
        ],
        { title: "Harness² · 只會執行已核准的 ACT 任務", placeHolder: "選擇比較方式，按 Esc 取消" },
      );
      if (!choice) return;
      if (id !== sessionId || client !== rpc) throw new Error("對話已切換，請重新選擇任務。");
      const result = multiAgentResultSchema.parse(
        await client.call("session.act", {
          sessionId: id,
          profile: "harness2",
          harness2: { mode: choice.mode, k: choice.k },
        }),
      );
      if (result.profile !== "harness2") throw new Error("目前執行中的任務使用其他模式。");
      const summary =
        "Harness² 完成 " +
        result.completedTaskIds.length +
        " 個任務，受阻 " +
        result.blockedTaskIds.length +
        " 個。";
      output.appendLine(summary);
      if (result.blockedTaskIds.length)
        void vscode.window.showWarningMessage(summary + " 請查看診斷紀錄。");
      else void vscode.window.showInformationMessage(summary);
    }),
    vscode.commands.registerCommand("scrapyard.syncToWorkspace", async () => {
      const client = requireSession();
      const synced = await client.call("session.sync_to_node", { sessionId });
      output.appendLine(`Sync result: ${JSON.stringify(synced)}`);
      void vscode.window.showInformationMessage("Scrapyard remote sync completed.");
    }),
    vscode.commands.registerCommand("scrapyard.steerSession", async () => {
      const client = requireSession();
      const content = await vscode.window.showInputBox({
        title: "Steer active Scrapyard session",
        prompt: "Enter a short correction or new constraint",
      });
      if (content) {
        await client.call("session.steer", { sessionId, content });
      }
    }),
    vscode.commands.registerCommand("scrapyard.queuePrompt", async () => {
      const client = requireSession();
      const content = await vscode.window.showInputBox({
        title: "Queue follow-up prompt (non-interrupting)",
        prompt: "Runs automatically after the current task finishes",
      });
      if (content) {
        await client.call("session.queue.add", { sessionId, content, sourceClient: "VSCODE" });
        void vscode.window.showInformationMessage("Queued follow-up prompt.");
      }
    }),
    vscode.commands.registerCommand("scrapyard.pauseSession", async () => {
      const client = requireSession();
      await client.call("session.pause", { sessionId });
      void vscode.window.showInformationMessage("Scrapyard session paused at next safe boundary.");
    }),
    vscode.commands.registerCommand("scrapyard.continueSession", async () => {
      const client = requireSession();
      const result = await client.call("session.continue", { sessionId });
      output.appendLine(`Continue result: ${JSON.stringify(result)}`);
      void vscode.window.showInformationMessage("Scrapyard session resumed / continued.");
    }),
    vscode.commands.registerCommand("scrapyard.stopSession", async () => {
      const client = requireSession();
      await client.call("session.stop", { sessionId });
      void vscode.window.showInformationMessage("Stop signal sent to Scrapyard session.");
    }),
    vscode.commands.registerCommand("scrapyard.retryTasks", async () => {
      const client = requireSession();
      const result = await client.call("session.retry", {
        sessionId,
        bumpThinking: true,
        execute: true,
      });
      output.appendLine(`Retry result: ${JSON.stringify(result)}`);
      void vscode.window.showInformationMessage("Retried blocked tasks with bumped thinking.");
    }),
    vscode.commands.registerCommand("scrapyard.answerNow", async () => {
      const client = requireSession();
      await client.call("session.answer_now", { sessionId });
      void vscode.window.showInformationMessage(
        "Answer Now requested — interrupting thinking to produce immediate answer.",
      );
    }),
    vscode.commands.registerCommand("scrapyard.setThinkingLevel", async () => {
      const client = requireSession();
      const level = await vscode.window.showQuickPick(["off", "low", "medium", "high", "max"], {
        title: "Select Scrapyard Thinking Level",
      });
      if (level) {
        await client.call("session.set_thinking", { sessionId, level });
        void vscode.window.showInformationMessage(`Thinking level set to ${level}.`);
      }
    }),
    vscode.commands.registerCommand("scrapyard.moreThinking", async () => {
      const client = requireSession();
      const note = await vscode.window.showInputBox({
        title: "More Thinking +",
        prompt: "Optional focus hint (leave empty to step up thinking level & budget)",
      });
      const state = await client.call("session.more_thinking", {
        sessionId,
        ...(note?.trim() ? { note: note.trim() } : {}),
      });
      output.appendLine(`More Thinking: ${JSON.stringify(state)}`);
      void vscode.window.showInformationMessage("Boosted thinking level & reasoning budget.");
    }),
    vscode.commands.registerCommand("scrapyard.toggleUltracode", async () => {
      const client = requireSession();
      const current = await client.call("session.controls", { sessionId });
      const currentlyEnabled = isRecord(current) && current.ultracode === true;
      const result = await client.call("session.ultracode", {
        sessionId,
        enabled: !currentlyEnabled,
      });
      output.appendLine(`UltraCode: ${JSON.stringify(result)}`);
      void vscode.window.showInformationMessage(
        currentlyEnabled
          ? "UltraCode mode disabled."
          : "UltraCode mode enabled (max thinking + thorough).",
      );
    }),
    vscode.commands.registerCommand("scrapyard.compactSession", async () => {
      const client = requireSession();
      const result = await client.call("session.compact", { sessionId });
      output.appendLine(`Compact: ${JSON.stringify(result)}`);
      void vscode.window.showInformationMessage("Session working state compacted.");
    }),
    vscode.commands.registerCommand("scrapyard.approvePlan", async () => {
      const route = activeRoute;
      if (!planPending || !route?.planSeq || route.sessionId !== sessionId)
        throw Error("請先檢視等待核准的計畫");
      await requireSession().call("approval.resolve", {
        sessionId,
        planSeq: route.planSeq,
        approved: true,
      });
    }),
    vscode.commands.registerCommand("scrapyard.reviewCheckpoint", () => reviewCheckpoint(false)),
    vscode.commands.registerCommand("scrapyard.compareLocal", () => reviewCheckpoint(true)),
    vscode.commands.registerCommand("scrapyard.restoreCheckpoint", async () => {
      const checkpointSha = await vscode.window.showInputBox({
        title: "Restore Scrapyard checkpoint",
        prompt: "Paste the checkpoint commit SHA",
      });
      if (checkpointSha) {
        await requireSession().call("checkpoint.restore", {
          sessionId,
          checkpointSha,
        });
      }
    }),
    vscode.workspace.registerTextDocumentContentProvider("scrapyard-base", {
      provideTextDocumentContent: (uri) => baseDocuments.get(uri.path) ?? "",
    }),
  );
  async function reviewCheckpoint(local: boolean) {
    if (local && !vscode.workspace.isTrusted) throw new Error("請先信任這個工作區。");

    const client = requireSession(),
      id = sessionId;
    const items = await client.call("session.checkpoints", { sessionId: id });
    if (!Array.isArray(items) || !items.length) {
      vscode.window.setStatusBarMessage("目前沒有 checkpoint", 3500);
      return;
    }
    const cp = await vscode.window.showQuickPick(
      items.toReversed().map((c) => ({
        label: String(c.label),
        description: String(c.sha).slice(0, 8),
        sha: String(c.sha),
      })),
      { title: "選擇 checkpoint" },
    );
    if (!cp || sessionId !== id) return;
    const list = await client.call("session.review", { sessionId: id, sha: cp.sha });
    if (!isRecord(list) || !Array.isArray(list.files)) throw new Error("無法讀取檔案清單");
    if (!list.files.length) {
      vscode.window.setStatusBarMessage("這個 checkpoint 沒有檔案變更", 3500);
      return;
    }
    const file = await vscode.window.showQuickPick(list.files.map(String), {
      title: "選擇要比較的檔案",
    });
    if (!file || sessionId !== id) return;
    const docs = checkpointDocumentsSchema.parse(
      await client.call("session.review", { sessionId: id, sha: cp.sha, file }),
    );
    if (sessionId !== id) return;
    const uri = (side: string) =>
      vscode.Uri.from({
        scheme: "scrapyard-base",
        path: "/checkpoint/" + id + "/" + cp.sha + "/" + side + "/" + file,
      });

    let left = docs.before;
    if (local) {
      const folder = await vscode.window.showWorkspaceFolderPick({
        placeHolder: "選擇本機資料夾以比對已儲存的 " + file,
      });
      if (!folder || sessionId !== id) return;
      if (!vscode.workspace.isTrusted || folder.uri.scheme !== "file")
        throw new Error("僅支援已信任的檔案工作區。");
      try {
        left = await localSnapshot(folder.uri.fsPath, file);
      } catch {
        throw new Error("無法比對本機檔案，請選擇同一路徑且不超過 512 KiB 的一般文字檔。");
      }
    }
    if (sessionId !== id) return;
    const before = uri(local ? "local-" + randomUUID() : "before"),
      after = uri("after");
    baseDocuments.set(before.path, left);
    baseDocuments.set(after.path, docs.after);
    await vscode.commands.executeCommand(
      "vscode.diff",
      before,
      after,
      file + (local ? " · 本機磁碟 ↔ " : " · ") + cp.description,
    );
  }
  async function restoreConversation() {
    if (!vscode.workspace.isTrusted) return;
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const saved = context.workspaceState.get<string>("scrapyard.conversation");
    if (!saved && (!root || !/^[a-f0-9-]{36}$/i.test(path.basename(root)))) return;
    restoring = true;
    const client = await ensureConnected(),
      catalog = await client.call("session.list", {});
    if (!isRecord(catalog) || !Array.isArray(catalog.sessions)) return;
    const target =
      catalog.sessions.find((s) => s.id === saved) ??
      catalog.sessions.find((s) => root && s.worktreePath === root);
    if (target && !sessionId) await attachToSession(target.id, !saved);
    restoring = false;
  }
  void restoreConversation().catch((error) => output.appendLine(String(error)));
}

async function pickRepository(client: ScrapyardRpcClient): Promise<string | undefined> {
  const catalog = await client.call("session.list", {});
  if (!isRecord(catalog) || !Array.isArray(catalog.repositories))
    throw new Error("無法取得專案清單");
  const items = catalog.repositories
    .filter((r): r is string => typeof r === "string")
    .map((r) => ({ label: r, clone: false }));
  const root = catalog.repositoryRoot;
  const host = new URL(
    vscode.workspace
      .getConfiguration("scrapyard")
      .get<string>("serverUrl", "ws://127.0.0.1:8080/v1/ws"),
  ).hostname;
  const localServer = ["127.0.0.1", "localhost", "[::1]"].includes(host);
  if (vscode.workspace.isTrusted && localServer && typeof root === "string")
    items.push({ label: "從 GitHub 或 Git URL 加入共用專案…", clone: true });
  const pick = await vscode.window.showQuickPick(items, { title: "選擇 Harness 專案" });
  if (!pick?.clone) return pick?.label;
  if (typeof root !== "string") return;
  const cloned = await vscode.commands.executeCommand<string | undefined>(
    "git.clone",
    undefined,
    root,
    { postCloneAction: "none", returnRepositoryPath: true },
  );
  if (!cloned) return;
  if (path.dirname(path.resolve(cloned)) !== path.resolve(root))
    throw new Error("請選擇 Harness 專案目錄作為 clone 位置");
  return path.basename(cloned);
}

export function deactivate(): void {
  const connection = rpc;
  rpc = null;
  connection?.close();
}

function registerNodeCapabilities(client: ScrapyardRpcClient): void {
  client.registerMethod("node.ide_query", async (params) => {
    const query = ideQuerySchema.parse(params);
    if (query.operation === "getDiagnostics") {
      const byUri = query.uri
        ? [
            {
              uri: vscode.Uri.parse(query.uri),
              diagnostics: vscode.languages.getDiagnostics(vscode.Uri.parse(query.uri)),
            },
          ]
        : vscode.languages.getDiagnostics().map(([uri, diagnostics]) => ({ uri, diagnostics }));
      return {
        operation: query.operation,
        diagnostics: byUri.map(({ uri, diagnostics }) => ({
          uri: uri.toString(),
          diagnostics: diagnostics.map((entry) => ({
            message: entry.message,
            severity: entry.severity,
            range: serializeRange(entry.range),
            code: typeof entry.code === "object" ? entry.code.value : entry.code,
            source: entry.source,
          })),
        })),
      };
    }
    const uri = vscode.Uri.parse(query.uri);
    const position = new vscode.Position(query.line, query.character);
    if (query.operation === "getDefinition") {
      const definitions = await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeDefinitionProvider",
        uri,
        position,
      );
      return {
        operation: query.operation,
        definitions: (definitions ?? []).map(serializeLocation),
      };
    }
    if (query.operation === "findReferences") {
      const locations = await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeReferenceProvider",
        uri,
        position,
      );
      return {
        operation: query.operation,
        locations: (locations ?? []).map(serializeLocation),
      };
    }
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      uri,
      position,
    );
    return {
      operation: query.operation,
      hovers: (hovers ?? []).map((hover) => ({
        range: hover.range ? serializeRange(hover.range) : null,
        contents: hover.contents.map(hoverContent),
      })),
    };
  });

  client.registerMethod("node.lsp_refactor", async (params) => {
    const input = lspRefactorInputSchema.parse(params);
    const uri = input.filePath.startsWith("file:")
      ? vscode.Uri.parse(input.filePath)
      : vscode.Uri.joinPath(
          vscode.workspace.workspaceFolders?.[0]?.uri ?? workspaceUri(),
          input.filePath,
        );
    if (input.action === "rename_symbol") {
      const edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit>(
        "vscode.executeDocumentRenameProvider",
        uri,
        new vscode.Position(input.line ?? 0, input.character ?? 0),
        input.newName,
      );
      if (!edit) {
        throw new Error("VS Code did not provide a rename edit");
      }
      const applied = await vscode.workspace.applyEdit(edit);
      if (!applied) {
        throw new Error("VS Code rejected the rename edit");
      }
      return {
        action: input.action,
        files: edit.entries().map(([entryUri]) => entryUri.toString()),
      };
    }
    const line = input.line ?? 0;
    const character = input.character ?? 0;
    const range = new vscode.Range(line, character, line, character);
    const kind =
      input.action === "organize_imports"
        ? vscode.CodeActionKind.SourceOrganizeImports
        : vscode.CodeActionKind.QuickFix;
    const actions =
      (await vscode.commands.executeCommand<vscode.CodeAction[]>(
        "vscode.executeCodeActionProvider",
        uri,
        range,
        kind.value,
      )) ?? [];
    const action =
      input.action === "apply_quick_fix"
        ? actions.find(
            (candidate) =>
              !input.fixTitleMatch ||
              candidate.title.toLowerCase().includes(input.fixTitleMatch.toLowerCase()),
          )
        : actions[0];
    if (!action) {
      throw new Error("VS Code did not provide a matching code action");
    }
    if (action.edit) {
      const applied = await vscode.workspace.applyEdit(action.edit);
      if (!applied) {
        throw new Error("VS Code rejected the code action edit");
      }
    }
    if (action.command) {
      await vscode.commands.executeCommand(
        action.command.command,
        ...(action.command.arguments ?? []),
      );
    }
    return {
      action: input.action,
      title: action.title,
      files: action.edit?.entries().map(([entryUri]) => entryUri.toString()) ?? [],
    };
  });

  client.registerMethod("node.apply_patch", async (params) => {
    const patch = requiredString(params, "patch");
    assertNoSuppression(patch);
    const approved = await vscode.window.showWarningMessage(
      "Scrapyard requested an apply_patch operation in this workspace.",
      { modal: true },
      "Apply",
    );
    if (approved !== "Apply") {
      throw new Error("apply_patch was rejected by the VS Code user");
    }
    const cwd = workspaceRoot();
    const check = await runProcess("git", ["apply", "--check", "--binary", "-"], cwd, patch);
    if (check.exitCode !== 0) {
      throw new Error(check.stderr);
    }
    const applied = await runProcess("git", ["apply", "--binary", "-"], cwd, patch);
    if (applied.exitCode !== 0) {
      throw new Error(applied.stderr);
    }
    const hygiene = await runLocalHygiene(cwd);
    await showNativeDiff(cwd);
    return { ok: true, hygiene };
  });

  client.registerMethod("node.exec_sandbox", async (params) => {
    const argv = params.argv;
    if (!Array.isArray(argv) || !argv.every((value) => typeof value === "string")) {
      throw new Error("argv must be an array of strings");
    }
    const approved = await vscode.window.showWarningMessage(
      `Scrapyard requested: ${argv.join(" ")}`,
      { modal: true },
      "Run",
    );
    if (approved !== "Run") {
      throw new Error("command was rejected by the VS Code user");
    }
    return runProcess(argv[0] ?? "", argv.slice(1), workspaceRoot());
  });
}

function requireSession(): ScrapyardRpcClient {
  if (!rpc || !sessionId) {
    throw new Error("no Scrapyard session is attached");
  }
  return rpc;
}

function workspaceRoot(): string {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    throw new Error("VS Code has no workspace folder");
  }

  return folder.uri.fsPath;
}

function workspaceUri(): vscode.Uri {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    throw new Error("VS Code has no workspace folder");
  }
  return folder.uri;
}

async function runProcess(
  command: string,
  args: string[],
  cwd: string,
  stdin?: string,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  if (!command) {
    throw new Error("command cannot be empty");
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (data: Buffer) => stdout.push(data));
    child.stderr.on("data", (data: Buffer) => stderr.push(data));
    child.once("error", reject);
    child.once("close", (exitCode) => {
      resolve({
        exitCode: exitCode ?? 1,
        stdout: Buffer.concat(stdout).toString(),
        stderr: Buffer.concat(stderr).toString(),
      });
    });
    child.stdin.end(stdin);
  });
}

function renderStatus(status: vscode.StatusBarItem, state: string): void {
  status.text = state === "disconnected" ? "$(rocket) Scrapyard" : `$(rocket) ${state.slice(0, 8)}`;
}

function serializeRange(range: vscode.Range): unknown {
  return {
    start: { line: range.start.line, character: range.start.character },
    end: { line: range.end.line, character: range.end.character },
  };
}

function serializeLocation(location: vscode.Location): unknown {
  return {
    uri: location.uri.toString(),
    range: serializeRange(location.range),
  };
}

function hoverContent(content: vscode.MarkdownString | vscode.MarkedString): unknown {
  if (typeof content === "string") {
    return content;
  }
  if (content instanceof vscode.MarkdownString) {
    return content.value;
  }
  return String(content.value);
}

function requiredString(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== "string" || !value) {
    throw new Error(`parameter ${JSON.stringify(key)} must be a string`);
  }
  return value;
}

async function runLocalHygiene(
  cwd: string,
): Promise<{ adapter: "biome" | "none"; fixedFiles: string[] }> {
  const changed = await runProcess(
    "git",
    ["ls-files", "-m", "-o", "--exclude-standard", "-z"],
    cwd,
  );
  if (changed.exitCode !== 0) {
    throw new Error(changed.stderr);
  }
  const files = changed.stdout.split("\0").filter(Boolean);
  if (files.length === 0) {
    return { adapter: "none", fixedFiles: [] };
  }
  const executable = path.join(
    cwd,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "biome.cmd" : "biome",
  );
  try {
    await access(executable);
  } catch {
    return { adapter: "none", fixedFiles: [] };
  }
  const checked = await runProcess(
    executable,
    ["check", "--write", "--no-errors-on-unmatched", ...files],
    cwd,
  );
  if (checked.exitCode !== 0) {
    throw new Error(checked.stderr.trim() || checked.stdout.trim() || "Biome hygiene failed");
  }
  return { adapter: "biome", fixedFiles: files };
}

async function showNativeDiff(cwd: string): Promise<void> {
  const changed = await runProcess(
    "git",
    ["ls-files", "-m", "-o", "--exclude-standard", "-z"],
    cwd,
  );
  if (changed.exitCode !== 0) {
    throw new Error(changed.stderr);
  }
  const files = changed.stdout.split("\0").filter(Boolean).slice(0, 4);
  for (const relativePath of files) {
    if (
      path.posix.isAbsolute(relativePath) ||
      path.posix.normalize(relativePath).startsWith("../")
    ) {
      continue;
    }
    const previous = await runProcess("git", ["show", `HEAD:${relativePath}`], cwd);
    const baseUri = vscode.Uri.from({
      scheme: "scrapyard-base",
      path: `/${relativePath}`,
      query: randomUUID(),
    });
    baseDocuments.set(baseUri.path, previous.exitCode === 0 ? previous.stdout : "");
    const currentUri = vscode.Uri.file(path.join(cwd, relativePath));
    await vscode.commands.executeCommand(
      "vscode.diff",
      baseUri,
      currentUri,
      `Scrapyard: ${relativePath}`,
    );
  }
}

class TaskRouteProvider implements vscode.TreeDataProvider<TaskRouteItem> {
  private route: TaskRoute | null = null;
  activity: ReturnType<typeof presentAgentActivity> = [];
  private readonly changed = new vscode.EventEmitter<TaskRouteItem | undefined | null>();
  readonly onDidChangeTreeData = this.changed.event;

  update(route: TaskRoute | null): void {
    this.route = route;
    this.activity = presentAgentActivity(route);
    this.changed.fire(undefined);
  }

  dispose(): void {
    this.changed.dispose();
  }

  getTreeItem(element: TaskRouteItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: TaskRouteItem): TaskRouteItem[] {
    if (!this.route) {
      const item = new TaskRouteItem("Attach a Scrapyard session to see its task route", "info");
      return [item];
    }
    if (!element) {
      const summary = new TaskRouteItem(this.route.objective ?? "Scrapyard Task Route", "summary");
      summary.description = `${workflowState(this.route.workflowMode).label} · ${workflowState(this.route.status).label}`;
      summary.tooltip = `${this.route.steps.length} planned steps`;
      return [summary, ...this.route.steps.map((step) => TaskRouteItem.step(step))];
    }
    if (!element.stepId || !this.route) {
      return [];
    }
    const assigned = this.route.steps.find((step) => step.id === element.stepId)?.assignedRunId;
    if (!assigned) {
      return [];
    }
    const rows = new Map(
      this.activity.flatMap((group) => group.runs.map((row) => [row.id, row] as const)),
    );
    return this.route.agentRuns
      .filter((run) => run.id === assigned || run.parentRunId === assigned)
      .map((run) => {
        const row = rows.get(run.id);
        const item = TaskRouteItem.run(run, row);
        if (row)
          item.command = {
            command: "scrapyard.openChat",
            title: "在對話查看代理活動",
            arguments: [{ sessionId: run.sessionId, runId: run.id }],
          };
        return item;
      });
  }
}

class TaskRouteItem extends vscode.TreeItem {
  constructor(
    label: string,
    kind: "summary" | "task" | "run" | "info",
    readonly stepId?: string,
  ) {
    super(
      label,
      kind === "task"
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
  }

  static step(step: TaskRoute["steps"][number]): TaskRouteItem {
    const item = new TaskRouteItem(step.title, "task", step.id);
    item.description = step.assignedRunId
      ? `${workflowState(step.status).label} / ${step.assignedRunId.slice(0, 8)}`
      : workflowState(step.status).label;
    item.iconPath = new vscode.ThemeIcon(statusIcon(step.status));
    item.tooltip = [
      `Status: ${step.status}`,
      `Attempt: ${step.attempt}`,
      `Verification: ${step.verification ?? "not declared"}`,
      step.dependencies.length > 0
        ? `Depends on: ${step.dependencies.join(", ")}`
        : "No dependencies",
      step.error ? `Error: ${step.error}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    return item;
  }

  static run(run: TaskRoute["agentRuns"][number], row?: AgentActivityRow): TaskRouteItem {
    const fallback = workflowState(run.status);
    const item = new TaskRouteItem(
      `${row?.name ?? run.role} · ${row?.status ?? fallback.label}`,
      "run",
    );
    item.description = `${run.wallTimeMs} ms`;
    const tone = row?.tone ?? fallback.tone;
    item.iconPath = new vscode.ThemeIcon(
      tone === "success"
        ? "check"
        : tone === "error"
          ? "error"
          : tone === "active"
            ? "sync~spin"
            : "info",
    );
    return item;
  }
}

function statusIcon(status: TaskStatus): string {
  if (status === "DONE") {
    return "check";
  }
  if (status === "IN_PROGRESS") {
    return "sync~spin";
  }
  if (status === "BLOCKED") {
    return "error";
  }
  return "circle-outline";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertNoSuppression(patch: string): void {
  const forbidden = [
    "@ts-ignore",
    "@ts-nocheck",
    "@ts-expect-error",
    "eslint-disable",
    "biome-ignore",
    "# noqa",
    "# type: ignore",
  ];
  const addedLines = patch
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"));
  const violation = forbidden.find((marker) => addedLines.some((line) => line.includes(marker)));
  if (violation) {
    throw new Error(`new suppression marker ${JSON.stringify(violation)} is blocked`);
  }
}
