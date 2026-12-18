// SPDX-License-Identifier: Apache-2.0
// Shared by the Chat UI workspace and the VS Code extension.
export const chatLabels = {
  pending: "待核准",
  rename: "重新命名",
  archive: "封存對話",
  restore: "還原對話",
  archived: "已封存",
  taskCenter: "任務中心",
  chat: "專案對話",
  board: "任務看板",
  changes: "程式碼變更",
  diagnostics: "診斷紀錄",
  send: "送出",
  planApproval: "計畫等待核准",
  approvePlan: "核准計畫",
  rejectPlan: "退回計畫",
  allowOnce: "允許這次操作",
  rejectOnce: "拒絕這次操作",
} as const;

export function pendingDecisions(session: {
  status: string;
  pendingToolApprovals?: number | undefined;
}) {
  return (session.pendingToolApprovals ?? 0) + Number(session.status === "WAITING_APPROVAL");
}

type Tone = "neutral" | "active" | "attention" | "success" | "error";
const statuses: Record<string, { label: string; tone: Tone }> = {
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
  PAUSED: { label: "已暫停", tone: "attention" },
};
export function workflowState(value: string): { label: string; tone: Tone } {
  return statuses[value.toUpperCase()] ?? { label: value, tone: "neutral" };
}
export function codeCaption(language: string, text: string): string {
  const count = text.replace(/\r?\n$/, "").split(/\r?\n/).length;
  return (language || "程式碼") + " · " + count + " 行";
}
