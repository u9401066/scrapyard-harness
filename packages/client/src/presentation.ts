// SPDX-License-Identifier: Apache-2.0
// Shared by the Chat UI workspace and the VS Code extension.
import type {
  ActivationRule,
  ActivationTrace,
  AssemblyRound,
  ProjectStatus,
  RecipeBook,
  RecipeSpec,
  RefinementReport,
  RefinementTactic,
  WorkflowBoard,
} from "@scrapyard/protocol";
export const workflowCheckpoints = {
  committed: { label: "已驗證提交", detail: "修改已提交至工作樹。後續步驟會先核對提交與檔案。" },
  promoted: {
    label: "已驗證變更",
    detail: "Harness² 已套用變更，尚未提交。後續步驟會核對工作樹內容。",
  },
  recovered: { label: "已復原提交", detail: "中斷後已核對提交收據。這一步不會重跑。" },
  drift: {
    label: "工作樹待核對",
    detail: "已暫停同一工作樹的派工。請比對上次完成的變更，還原差異後重試，或重新規劃。",
  },
  uncertain: {
    label: "寫入待核對",
    detail: "上次寫入中斷，請先確認檔案與外部操作結果，再決定是否重試。",
  },
} satisfies Record<
  NonNullable<WorkflowBoard["nodes"][number]["checkpoint"]>,
  { label: string; detail: string }
>;
export function projectProviderLabel(repo: Pick<ProjectStatus, "provider">) {
  return { local: "本機", github: "GitHub", gitlab: "GitLab", other: "其他遠端" }[
    repo.provider ?? "local"
  ];
}
export const chatLabels = {
  pending: "待核准",
  failedReply: "回覆未完成，沒有可交付的答案。",
  rename: "重新命名",
  archive: "封存對話",
  restore: "還原對話",
  archived: "已封存",
  taskCenter: "收件匣",
  projects: "專案",
  repositories: "儲存庫管理",
  quickPlan: "快速規劃",
  details: "工作詳情",
  verification: "驗證",
  chat: "專案對話",
  board: "任務看板",
  workflow: "工作流程",
  changes: "程式碼變更",
  diagnostics: "診斷紀錄",
  send: "送出",
  planApproval: "計畫等待核准",
  approvePlan: "核准計畫",
  rejectPlan: "退回計畫",
  allowOnce: "允許這次操作",
  rejectOnce: "拒絕這次操作",
} as const;

/** Compact only the title. Original turn content remains available to clients. */
export function conversationHeading(value: string) {
  return (
    value
      .replace(/^\/plan\s+/u, "")
      .split(/\r?\n/u, 1)[0]
      ?.trim() || "新對話"
  );
}

/** Collapse the gateway echo only when the current session and every step match. */
export function planEnvelope(
  id: string,
  steps: readonly { title: string; verification: string | null }[],
) {
  const lines = [
    "Session ID: `" + id + "`",
    ...steps.map((step) => "- " + step.title + "\n  Verify: " + step.verification),
  ];
  // The event store's chatReplyText removes the gateway details wrapper before delivery.
  return "PlanSpec waiting for approval (Session " + id.slice(0, 8) + ")\n\n" + lines.join("\n");
}

/** Match the first project turn only when the server plan, revision and every step agree. */
export function projectPlanEnvelope(
  id: string,
  summary: string,
  planSeq: number,
  steps: readonly { title: string; verification: string | null }[],
) {
  return [
    "Draft PlanSpec\n\nSession ID: `" + id + "`\n",
    summary,
    `Plan #${planSeq} · /approve ${planSeq} · /reject ${planSeq}`,
    ...steps.map((step) => "- " + step.title + "\n  Verify: " + step.verification),
  ].join("\n");
}

export function pendingDecisions(session: {
  status: string;
  pendingToolApprovals?: number | undefined;
}) {
  return (session.pendingToolApprovals ?? 0) + Number(session.status === "WAITING_APPROVAL");
}

type Tone = "neutral" | "active" | "attention" | "success" | "error";
const statuses: Record<string, { label: string; tone: Tone }> = {
  STEPS_DONE: { label: "步驟已完成", tone: "success" },
  IDLE: { label: "尚未規劃", tone: "neutral" },
  REJECTED: { label: "計畫已退回", tone: "attention" },
  CANCELLED: { label: "已停止", tone: "neutral" },
  INTERRUPTED: { label: "規劃中斷", tone: "error" },
  PLANNING: { label: "規劃中", tone: "active" },
  PLAN: { label: "規劃", tone: "neutral" },
  ACT: { label: "執行", tone: "active" },
  RUNNING: { label: "進行中", tone: "active" },
  WAITING_APPROVAL: { label: "等待核准", tone: "attention" },
  PENDING: { label: "待處理", tone: "neutral" },
  IN_PROGRESS: { label: "執行中", tone: "active" },
  BLOCKED: { label: "受阻", tone: "attention" },
  DONE: { label: "完成", tone: "success" },
  COMPLETED: { label: "已完成", tone: "success" },
  FAILED: { label: "失敗", tone: "error" },
  HELD: { label: "步驟暫緩", tone: "attention" },
  PAUSED: { label: "已暫停", tone: "attention" },
};
export function workflowState(value: string): { label: string; tone: Tone } {
  return statuses[value.toUpperCase()] ?? { label: value, tone: "neutral" };
}
export { codeCaption, displayLines, nextCodeFence } from "./code-fences.js";

// The preview is the change to the role ceiling, before task routing.
export const recipeLabels = {
  strategy: {
    inherit: "繼承專案",
    sliding: "逐輪縮減",
    brief: "摘要優先",
    batch: "批次縮減",
    adaptive: "自適應",
  },
  editor: {
    auto: "自動",
    unified: "統一差異",
    "search-replace": "搜尋取代",
    "whole-file": "小檔整檔提案",
  },
  profile: { balanced: "平衡", compact: "優先縮減", preserve: "保留細節" },
} as const;
export const activationLabels = {
  role: {
    any: "不限角色",
    coder: "實作",
    explorer: "探索",
    verifier: "驗證",
    orchestrator: "主 Agent",
    custom: "自訂角色",
  },
  intent: {
    any: "不限任務",
    search: "搜尋定位",
    change: "程式修改",
    verify: "測試審查",
    debug: "除錯分析",
    git: "Git 歷史",
    github: "GitHub 協作",
    goals: "子目標",
    terminal: "互動終端",
    mcp: "MCP 檢索",
  },
  reason: {
    selected: "已選用",
    disabled: "對話已停用",
    negative: "指令排除",
    role: "角色不符",
    intent: "任務條件未命中",
    idle: "路由未選用",
    minimal: "精簡模式已排除",
    limited: "受階段或模型上限限制",
  },
  source: { objective: "目標", task: "步驟", steering: "指引" },
} as const satisfies {
  role: Record<ActivationRule["role"], string>;
  intent: Record<ActivationRule["intent"], string>;
  reason: Record<ActivationTrace["decisions"][number]["reason"], string>;
  source: Record<ActivationTrace["signals"][number]["source"], string>;
};
const roundReasons = {
  ...activationLabels.reason,
  limited: "模型工具上限",
  phase: "目前階段排除",
  revoked: "本次執行已撤權",
};

// The verdict belongs to the run. A returned tool result never verifies a task.
export function presentAssemblyRound(
  round: AssemblyRound,
  preview?: readonly string[],
  reason?: (name: string) => string,
) {
  const { tools, step, limit, role, seq, agentRunId, recipeRevision, configurationRevision } =
    round;
  const legacy = step === null;
  const title = [
    activationLabels.role[role],
    legacy ? "舊路由快照" : "第 " + step + " 步",
    "#" + seq,
  ].join(" · ");
  const version = [
    "執行 " + agentRunId.slice(0, 8),
    recipeRevision ? "配方套用 #" + recipeRevision : "預設配方",
    configurationRevision ? "設定 #" + configurationRevision : "初始設定",
    ...(limit ? ["工具上限 " + limit] : []),
  ].join(" · ");
  const verification = {
    approved: "整次執行驗收通過",
    rejected: "整次執行驗收未過",
    unknown: "無驗收結論",
  }[round.verification];
  const verdict = workflowState(round.status).label + " · " + verification;
  const counts = {
    available: tools.filter((t) => t.available).length,
    selected: tools.filter((t) => t.selected).length,
    submitted: tools.filter((t) => t.submitted).length,
    requested: tools.reduce((n, t) => n + t.requested, 0),
    started: tools.reduce((n, t) => n + t.started, 0),
    returned: tools.reduce((n, t) => n + t.returned, 0),
  };
  const countsText = legacy
    ? "送模 " + counts.submitted + " 項，舊紀錄沒有逐步呼叫資料"
    : [
        "角色可用 " + counts.available,
        "入選 " + counts.selected,
        "送模 " + counts.submitted,
        "請求 " + counts.requested,
        "執行 " + counts.started,
        "成功回傳 " + counts.returned,
        ...(round.unavailable ? ["不可用 " + round.unavailable] : []),
      ].join(" · ");
  const rows = tools.map((t) => {
    const changed = !legacy && preview !== undefined && preview.includes(t.name) !== t.submitted;
    const details = [
      ...(changed ? [t.submitted ? "本輪額外送模" : "僅預覽選用"] : []),
      ...(changed && t.submitted && reason ? ["預覽" + reason(t.name)] : []),
      ...(t.excluded ? [roundReasons[t.excluded]] : t.submitted && !changed ? ["已送模"] : []),
      ...(t.revoked ? ["回應前已撤權"] : []),
      ...(t.requested ? ["請求 " + t.requested] : []),
      ...(t.requested || t.started ? ["執行 " + t.started] : []),
      ...(t.returned ? ["成功回傳 " + t.returned] : []),
      ...(t.failed ? ["失敗 " + t.failed] : []),
      ...(t.blocked ? ["重複阻擋 " + t.blocked] : []),
    ].join(" · ");
    return {
      name: t.name,
      details,
      highlight:
        changed ||
        !!(t.revoked || t.requested || t.started || t.failed || t.blocked || t.returned) ||
        (!!t.excluded && t.selected),
    };
  });
  if (!legacy)
    for (const name of preview ?? [])
      if (!tools.some((t) => t.name === name))
        rows.push({ name, details: "僅預覽選用 · 當時可用清單未列出", highlight: true });
  return { title, version, verdict, countsText, rows };
}

export function activationLabel(rule?: ActivationRule) {
  return rule
    ? activationLabels.role[rule.role] +
        " · " +
        activationLabels.intent[rule.intent] +
        (rule.includeReads ? " · 加入唯讀工具" : "")
    : "自動路由";
}
export function compareRecipe(book: RecipeBook, target: RecipeSpec) {
  const from = book.current;
  const changes: string[] = [];
  const excluded = (spec: RecipeSpec) =>
    new Set(book.controls.filter((c) => spec.disabled.includes(c.name)).flatMap((c) => c.tools));
  const a = excluded(from),
    b = excluded(target);
  for (const c of book.controls)
    if (from.disabled.includes(c.name) !== target.disabled.includes(c.name))
      changes.push((target.disabled.includes(c.name) ? "停用 " : "啟用 ") + c.name);
  for (const c of book.controls) {
    const before = activationLabel(from.conditions?.find((r) => r.plugin === c.name));
    const after = activationLabel(target.conditions?.find((r) => r.plugin === c.name));
    if (before !== after) changes.push(c.name + " 啟動條件 " + before + " → " + after);
  }
  if (from.minimal !== target.minimal)
    changes.push(target.minimal ? "啟用精簡工具" : "關閉精簡工具");
  if (from.strategy !== target.strategy)
    changes.push(
      "閱讀策略 " +
        recipeLabels.strategy[from.strategy] +
        " → " +
        recipeLabels.strategy[target.strategy],
    );
  if (from.profile !== target.profile)
    changes.push(
      "保留偏好 " +
        recipeLabels.profile[from.profile] +
        " → " +
        recipeLabels.profile[target.profile],
    );
  if (from.editor !== target.editor)
    changes.push(
      "編輯格式 " + recipeLabels.editor[from.editor] + " → " + recipeLabels.editor[target.editor],
    );
  const roles = book.roles.map(({ name, tools }) => {
    const before = tools.filter(
      (t) => !a.has(t) && (!from.minimal || book.minimalTools.includes(t)),
    );
    const after = tools.filter(
      (t) => !b.has(t) && (!target.minimal || book.minimalTools.includes(t)),
    );
    return {
      name,
      before: before.length,
      after: after.length,
      added: after.filter((t) => !before.includes(t)),
      removed: before.filter((t) => !after.includes(t)),
    };
  });
  return { changes, roles };
}

export const audiences = {
  coder: "Coder · 實作",
  explorer: "Explorer · 探索",
  verifier: "Verifier · 驗證",
  all: "此節點所有角色",
  board: "只留在圖上",
} as const;
export const noteSource = {
  WEB: "Web",
  VSCODE: "VS Code",
  orchestrator: "主 Agent",
  coder: "上游 Coder",
} as const;
export const capabilityLabels = {
  locate: "定位",
  patch: "修補",
  diagnostics: "診斷",
  test: "終端機",
  external: "MCP",
} as const;

/** Host-owned strings for the independently versioned Orca Web renderer. */
export const workbenchLabels = {
  ...chatLabels,
  brand: "Scrapyard",
  menu: "對話側欄",
  close: "收合側欄",
  search: "搜尋對話或專案",
  select: "開啟對話",
  recent: "最近對話",
  general: "一般對話",
  projectSection: "專案",
  standalone: "獨立對話",
  openProject: "開啟專案",
  ungrouped: "所有對話",
  projectsUnavailable: "暫時無法載入專案",
  repoCount: "個儲存庫",
  noSessions: "尚無對話",
  noProjects: "尚無專案，可從專案管理建立",
  locateCurrent: "定位目前對話",
  railWidth: "側欄寬度",
  linkTools: "VS Code、GitHub 與其他工具",
  clearSearch: "清除搜尋",
  byProject: "依專案",
  byRecent: "依最近更新",
  organizeBy: "對話排序",
  otherActions: "對話選項",
  empty: "沒有符合的對話",
  newChat: "新對話",
  tasks: chatLabels.taskCenter,
  projects: "專案管理",
  assembly: "Agent 組裝圖",
  plugins: "工作區設定",
  commands: "快速操作",
  terminal: "工作樹終端",
  lightweight: "切換至輕量聊天",
} as const;

// Web, Orca and VS Code share the same distinctions between a passing trial,
// a written worktree and a transferable lesson. Never render a raw event here.
const tactics: Record<RefinementTactic, string> = {
  inspect: "先讀再改",
  contract: "工具契約",
  audit: "逐項審查",
  bindings: "名稱綁定",
  symbol: "語意改名",
  references: "引用關係",
  tests: "測試對照",
  boundary: "邊界檢查",
  scope: "縮小範圍",
  format: "保留格式",
};
const phases = {
  reference: "基準",
  invariant: "通用策略",
  domain: "領域策略",
  compose: "合成重跑",
};
const outcomes = {
  approved: "通過",
  "verifier-rejected": "驗證未過",
  "no-edit": "未修改",
  "execution-error": "執行失敗",
  diagnostics: "診斷未過",
  hook: "檢查未過",
  budget: "預算用盡",
  cancelled: "已取消",
};
const comparisons = {
  "new-pass": "基準未通過，合成結果通過",
  "fewer-failures": "合成結果的失敗訊號較少",
  "more-failures": "修改相同，但合成時出現更多失敗訊號",
  "different-edit": "兩版修改不同，無法直接比較用量",
  "lower-cost": "修改與失敗數相同，合成用量降低超過 5%",
  "no-gain": "本次合成未達改善門檻",
};
export function describeRefinement(report: RefinementReport) {
  const { mode, k, trials, selectedLane, supported } = report;
  const strategy = (items: RefinementTactic[]) => items.map((item) => tactics[item]).join("、");
  const count = (value: number) => value.toLocaleString("en-US");
  const tokens = trials.reduce((n, t) => n + t.tokens, 0);
  const failed = trials.reduce((n, t) => n + t.failures, 0);
  const passed = trials.filter((t) => t.outcome === "approved").length;
  const chosen = trials.find((t) => t.phase === "compose" && t.lane === selectedLane);
  return {
    title: `Harness² · ${passed} / ${trials.length} 次通過`,
    usage: `${mode === "parallel" ? "平行" : "循序"} · 已記錄 ${trials.length} / ${k * 4} 次 · ${count(tokens)} tokens · ${failed} 次失敗訊號`,
    status: chosen
      ? `已寫回隔離工作樹 · 合成第 ${chosen.lane + 1} 組，合併 main 需另行審查`
      : "本輪沒有寫回紀錄",
    comparison: report.comparison ? comparisons[report.comparison] : null,
    transfer: supported.length
      ? "下次優先嘗試" + strategy(supported)
      : "沒有足夠證據讓策略跨任務沿用",
    rows: trials.map((t) => ({
      phase: phases[t.phase] + (k > 1 ? " · 第 " + (t.lane + 1) + " 組" : ""),
      outcome: outcomes[t.outcome],
      details: [
        strategy(t.tactics),
        count(t.tokens) + " tokens",
        (t.ms / 1000).toFixed(1) + " 秒",
        t.failures ? t.failures + " 次失敗訊號" : "",
      ]
        .filter(Boolean)
        .join(" · "),
      selected: t === chosen,
      passed: t.outcome === "approved",
    })),
  };
}

export {
  type AgentActivityEvent,
  type AgentActivityGroup,
  type AgentActivityRow,
  presentAgentActivity,
} from "./agent-activity.js";
export { presentImprovement } from "./improvement.js";
export { presentOutput } from "./output.js";
