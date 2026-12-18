// SPDX-License-Identifier: Apache-2.0
// Shared by the Chat UI workspace and the VS Code extension.
import type { RecipeBook, RecipeSpec } from "@scrapyard/protocol";
export const chatLabels = {
  pending: "待核准",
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
export function codeCaption(language: string, text: string): string {
  const count = text.replace(/\r?\n$/, "").split(/\r?\n/).length;
  return (language || "程式碼") + " · " + count + " 行";
}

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
