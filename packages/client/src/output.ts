// SPDX-License-Identifier: Apache-2.0
import type { OutputReport } from "@scrapyard/protocol";

const phases = { chat: "聊天", plan: "規劃", act: "執行", edit: "準備修改", review: "審查" };
const limits = {
  target: "符合需求",
  route: "模型設定限制",
  reserve: "回覆預留限制",
  window: "視窗空間不足",
  session: "對話預算限制",
  output: "本次任務的剩餘輸出額度",
};
const tokens = (value: number) => value.toLocaleString("zh-TW") + " tokens";

// A plan only bounds the request. A second plan is not proof of a successful answer.
export function presentOutput(report?: OutputReport | null) {
  if (report === undefined) return;
  if (report === null)
    return {
      cap: "無法確認單次輸出上限",
      status: "用量資料格式異常",
      phase: "",
      reason: "",
      detail: "請重新開啟對話以更新紀錄。",
      tone: "attention",
    };
  const { plan, latestRejection: rejected, retryStarted } = report;
  if (!plan && !rejected) return;
  const limit = plan?.outputTokens ?? rejected?.outputTokens;
  const cap = limit == null ? "單次輸出上限未回報" : "單次輸出上限 " + tokens(limit);
  const phase = plan ? phases[plan.phase] + " · 第 " + plan.attempt + " 次請求" : "";
  const reason = plan ? limits[plan.limitedBy] : "";
  const blocked = plan?.outputTokens === 0;
  const planning = [phase, reason, blocked ? "空間不足，未送出" : ""].filter(Boolean).join(" · ");
  if (!rejected) {
    return {
      cap,
      phase,
      reason,
      status: blocked ? "空間不足，未送出" : "",
      detail: planning,
      tone: blocked ? "attention" : "muted",
    };
  }
  const stream = rejected.kind === "stream-incomplete";
  const incident = stream ? "最近一次串流中斷" : "最近一次輸出截斷";
  const next = rejected.nextOutputTokens;
  const action = rejected.action ?? (next == null ? "stop" : "grow");
  const strategy = {
    grow: "加量重試" + (next == null ? "" : "至 " + tokens(next)),
    narrow: "縮小範圍重試",
    restart: "重新產生",
    stop: stream ? "已停止重試" : "無法再加量",
  }[action];
  // An unavailable allocation wins over an earlier proposed retry.
  const status =
    incident +
    " · " +
    (blocked
      ? "空間不足，未送出"
      : (action === "stop" ? "" : retryStarted ? "已規劃" : "可") + strategy);
  const attempt =
    "第 " +
    rejected.attempt +
    "/" +
    rejected.limit +
    " 次請求" +
    (rejected.outputTokens == null ? "" : "，當時上限 " + tokens(rejected.outputTokens));
  const detail =
    attempt +
    "，未採用這次不完整的回覆。" +
    (blocked || action === "stop" ? "可分段提問或縮小修改範圍。" : "請以後續完整回覆為準。");
  return {
    cap,
    phase,
    reason,
    status,
    detail,
    tone: blocked || action === "stop" ? "attention" : "active",
  };
}
