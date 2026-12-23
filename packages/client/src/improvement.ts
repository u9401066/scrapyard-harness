// SPDX-License-Identifier: Apache-2.0
import type { ImprovementProgress } from "@scrapyard/protocol";

const progressStates: Record<ImprovementProgress["state"], string> = {
  "daily-cap": "已達單日上限",
  "no-new-work": "等待新方向",
  "discovery-backoff": "探索暫緩",
  duplicate: "重複提案",
  interrupted: "上次執行中斷",
  timeout: "執行逾時",
  model: "模型不符",
  endpoint: "模型連線設定異常",
  usage: "缺少用量紀錄",
  role: "角色不符",
  plan: "計畫未通過",
  isolation: "隔離檢查失敗",
  "missing-edit": "缺少修改",
  "too-large": "超出修改上限",
  unverified: "尚未驗證",
  "service-or-version-unavailable": "等待服務或版本核對",
  paused: "已暫停",
  running: "執行中",
  queued: "待派工",
  idle: "等待下一輪",
  cooldown: "冷卻中",
  "production-busy": "優先處理使用者任務",
  "disk-low": "磁碟空間不足",
  "safety-stop": "安全檢查暫停",
  draft: "候選待測",
  proposed: "提出方案",
  skip: "略過",
  invalid: "格式不符",
  mismatch: "結果不符",
  exact: "精確符合",
  equivalent: "等效",
  budget: "用量已達上限",
  incomplete: "未完成",
  "worker-error": "執行失敗",
  baseline: "基準不符",
  busy: "等待資源",
  scope: "超出範圍",
  stale: "回報逾時",
  unavailable: "進度暫時無法讀取",
  unknown: "狀態未確認",
};
const areas = {
  search: "程式搜尋",
  editing: "程式編輯",
  planning: "任務規劃",
  client: "用戶端",
  memory: "記憶與上下文",
  other: "一般",
};
const stages = {
  setup: "準備執行",
  coder: "編寫中",
  verifier: "驗證中",
  plan: "規劃",
  inspect: "檢查",
  grade: "評分",
  "store-idea": "登記提案",
  propose: "提案",
  other: "處理中",
};
const kinds = {
  draft: "候選修改",
  discovery: "探索",
  control: "控制題",
  candidate: "候選驗證",
  other: "試驗",
};
function progressTone(state: ImprovementProgress["state"]) {
  if (
    ["unavailable", "worker-error", "isolation", "timeout", "mismatch", "invalid"].includes(state)
  )
    return "error";
  if (state === "running") return "active";
  if (["queued", "idle", "cooldown", "proposed", "exact", "equivalent"].includes(state))
    return "muted";
  return "attention";
}

export function presentImprovement(p: ImprovementProgress) {
  const state = progressStates[p.state];
  const time = (value: number) => new Date(value).toLocaleString("zh-TW", { hour12: false });
  const next =
    p.next && p.next !== "other" && p.next !== "running"
      ? { ...progressStates, ...kinds }[p.next]
      : "";
  const phases = {
    request: "等待模型",
    response: "已收到回應",
    tool: "呼叫工具",
    final: "提交結果",
  };
  const details = p.runs.map((r) => {
    const duration =
      r.ended === null ? "尚無結束紀錄" : ((r.ended - r.started) / 1000).toFixed(1) + " 秒";
    const outcome =
      r.task === "BLOCKED"
        ? "受阻"
        : r.task === "DONE"
          ? "執行結束"
          : r.task === "IN_PROGRESS"
            ? "進行中"
            : "";
    // A behavior receipt records execution only. It never certifies a passing patch.
    const gate = (label: string, value: boolean | null) => ({
      label: label + (value === null ? "待確認" : value ? "通過" : "未通過"),
      tone: value === null ? "muted" : value ? "success" : "error",
    });
    const checks =
      r.kind === "discovery"
        ? [{ label: "探索階段尚未驗證功能", tone: "muted" }]
        : [
            gate("語法", r.syntax),
            gate("範圍", r.boundary),
            {
              label:
                "行為測試" + (r.behavior === null ? "待確認" : r.behavior ? "已執行" : "未執行"),
              tone: r.behavior === null ? "muted" : r.behavior ? "active" : "attention",
            },
          ];
    const stage = [stages[r.stage], outcome, duration].filter(Boolean).join(" · ");
    const usage = [
      r.requests + " 次請求",
      r.tokens.toLocaleString("en-US") + " tokens",
      "快取 " + r.cache.toLocaleString("en-US"),
      "模型 " + (r.ms / 1000).toFixed(1) + " 秒",
    ];
    const events = r.turns?.length
      ? r.turns.map((t, i) => ({
          title: "#" + (i + 1) + " " + t.role + " · " + phases[t.phase],
          usage: t.tokens ? t.tokens + " tokens · " + (t.ms / 1000).toFixed(1) + " 秒" : "",
          tools: t.tools.join(" → "),
        }))
      : [
          { title: "角色", usage: "", tools: r.roles.join(" → ") },
          { title: "工具", usage: "", tools: r.tools.join(" → ") },
        ].filter((e) => e.tools);
    const diagnostics = "工具錯誤 " + r.toolErrors + " · 截斷 " + r.truncated;
    return {
      id: r.started,
      time: time(r.started),
      title: areas[r.area] + " · " + kinds[r.kind],
      status: progressStates[r.status],
      tone: progressTone(r.status),
      tokens: r.tokens,
      hasTurns: Boolean(r.turns?.length),
      hasWarnings: r.toolErrors > 0 || r.truncated > 0,
      stage,
      usage,
      events,
      checks,
      diagnostics,
      // Keep the IDE's plain-text report in chronological order.
      lines: [
        stage,
        usage.join(" · "),
        ...events.map(
          (e) => e.title + (e.usage ? " · " + e.usage : "") + (e.tools ? "　" + e.tools : ""),
        ),
        diagnostics,
        checks.map((check) => check.label).join(" · "),
      ],
    };
  });
  return {
    state,
    tone: progressTone(p.state),
    title: "Glimmer · " + state,
    checked: p.checked ? "最後回報 " + time(p.checked) : "尚無可用回報",
    summary: p.checked
      ? "累計 " +
        p.total +
        " 輪 · " +
        p.proposals +
        " 個提案 · " +
        p.controls +
        " 次控制試驗" +
        (next ? " · 下一步 " + next : "")
      : "",
    directions: p.directions.map(
      (d) =>
        areas[d.area] +
        "　" +
        d.proposals +
        " 個提案，" +
        d.readyForTests +
        " 個待測，" +
        d.verified +
        " 個待審",
    ),
    details,
  };
}
