// SPDX-License-Identifier: Apache-2.0
import type { WorkflowBoard } from "@scrapyard/protocol";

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
