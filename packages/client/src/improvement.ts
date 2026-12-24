// SPDX-License-Identifier: Apache-2.0
import type { ImprovementLane, ImprovementProgress, ImprovementRun } from "@scrapyard/protocol";

import { describeTools, describeWork, groupWork, scopeReason } from "./improvement-threads.js";

const progressStates: Record<ImprovementProgress["state"], string> = {
  "daily-cap": "已達單日上限",
  "review-backlog": "優先驗證",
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

const models: Record<ImprovementLane["lane"], string> = {
  glimmer: "Glimmer",
  inkling: "Inkling",
  ds1214: "DS1214",
};
const testResults = {
  "not-run": { label: "行為測試未執行", tone: "attention" },
  passed: { label: "行為測試通過", tone: "success" },
  failed: { label: "行為測試失敗", tone: "error" },
  unknown: { label: "行為測試結果未知", tone: "muted" },
};
const reviews = {
  pending: { label: "待人工審查", tone: "attention" },
  approved: { label: "審查通過", tone: "success" },
  rejected: { label: "審查拒絕", tone: "error" },
  unknown: { label: "審查未確認", tone: "muted" },
};
const integrations = {
  integrated: { label: "已整合", tone: "success" },
  "not-integrated": { label: "未整合", tone: "muted" },
  unknown: { label: "整合未確認", tone: "muted" },
};
const reasons = {
  syntax: "語法檢查",
  boundary: "修改邊界",
  behavior: "行為測試",
  scope: "修改範圍",
  duplicate: "重複提案",
  manual: "人工判斷",
  other: "其他原因",
};
function resultChecks(r: ImprovementRun) {
  const gate = (label: string, value: boolean | null) => ({
    label: label + (value === null ? "待確認" : value ? "通過" : "未通過"),
    tone: value === null ? "muted" : value ? "success" : "error",
  });
  const replay = r.work?.replay;
  if (replay)
    return [
      gate("語法", r.syntax),
      gate("範圍", r.boundary),
      {
        label:
          "維護者回放 · 原版 " +
          replay.baseline +
          "/" +
          replay.total +
          " → 本稿 " +
          replay.passed +
          "/" +
          replay.total,
        tone: "success",
      },
      replay.decision === "integrated" ? integrations.integrated : integrations["not-integrated"],
    ];
  // Legacy behaviorTested says only that a check ran. It carries no verdict.
  const test = r.behaviorResult
    ? testResults[r.behaviorResult]
    : r.behavior === false
      ? testResults["not-run"]
      : {
          label: r.behavior ? "行為測試已執行" : "行為測試待確認",
          tone: r.behavior ? "active" : "muted",
        };
  const checks =
    r.kind === "discovery" && !r.behaviorResult
      ? [{ label: "探索階段尚未驗證功能", tone: "muted" }]
      : [gate("語法", r.syntax), gate("範圍", r.boundary), test];
  if (r.review || r.integration || r.behaviorResult) {
    checks.push(reviews[r.review ?? "unknown"], integrations[r.integration ?? "unknown"]);
  }
  const blocked = scopeReason(r);
  if (blocked) checks.push({ label: blocked, tone: "error" });
  if (r.reason) checks.push({ label: "原因 · " + reasons[r.reason], tone: "muted" });
  return checks;
}

const waits: Partial<Record<ImprovementProgress["state"], string>> = {
  paused: "需人工恢復派工。",
  "daily-cap": "等待單日名額釋出。",
  "review-backlog": "待測提案較多，暫緩新選題，仍可處理現有工作。",
  "discovery-backoff": "暫緩探索，稍後重新評估。",
  "production-busy": "先處理使用者工作，空閒後再評估。",
  busy: "等待資源釋出。",
  cooldown: "等待冷卻結束。",
  "no-new-work": "等待新提案或人工指定方向。",
  "safety-stop": "請先人工檢查安全限制。",
  "disk-low": "請先清理磁碟空間。",
  "service-or-version-unavailable": "請檢查服務與版本是否相符。",
  "worker-error": "請檢查執行服務。",
  endpoint: "請核對模型連線設定。",
  stale: "回報逾時，請檢查服務。",
  unavailable: "請檢查服務及進度資料。",
};
const time = (value: number) => new Date(value).toLocaleString("zh-TW", { hour12: false });
function scheduling(s: ImprovementLane | ImprovementProgress, runs: ImprovementRun[]) {
  const model = s.lane ? models[s.lane] : "排程";
  const current = runs.find((r) => r.lane === s.lane);
  const waiting =
    s.state === "running" &&
    current?.status === "running" &&
    current.ended === null &&
    current.turns?.at(-1)?.phase === "request";
  const state = progressStates[s.state];
  const health =
    s.state === "stale" || !s.health || s.health === "unknown"
      ? "服務狀態未確認"
      : s.health === "healthy"
        ? "模型目錄可用"
        : "模型目錄無法驗證";
  const inference = waiting
    ? "已送出模型請求，等待回應"
    : current?.status === "timeout"
      ? "上一輪推論逾時"
      : "推論狀態未確認";
  const quota =
    s.discoveries24h !== undefined
      ? "近 24 小時探索 " + s.discoveries24h + " 次"
      : s.remaining === undefined
        ? "剩餘名額未回報"
        : "剩餘 " + s.remaining + " 次";
  const earliest = s.earliest
    ? "最早再評估 " + time(s.earliest) + "，不保證開工。"
    : "再評估時間未定。";
  const last = s.lastSuccess ? "最近成功 " + time(s.lastSuccess) : "最近成功未回報";
  const next = s.next && s.next in kinds ? "下一步 " + kinds[s.next as keyof typeof kinds] : "";
  const description = [health, inference, next].filter(Boolean).join(" · ");
  const note = waits[s.state] ?? (s.health === "unavailable" ? "請檢查模型服務。" : "");
  const checked = s.checked ? "最後回報 " + time(s.checked) : "尚無可用回報";
  const title = [model, state, quota].join(" · ");
  return {
    model,
    state,
    quota,
    title,
    tone: progressTone(s.state),
    lines: [description, note + earliest, last, checked],
  };
}

// A receipt is a run, not a unique proposal. Do not add pending attempts,
// old ungraded checks or control experiments to the success denominators.
function recentQuality(runs: ImprovementRun[]) {
  const completed = runs.filter(
    (r) => r.ended !== null && !["running", "busy", "queued", "unknown"].includes(r.status),
  );
  if (!completed.length) return;
  const proposals = completed.filter((r) => r.kind === "discovery");
  const drafts = completed.filter((r) => r.kind === "draft");
  const tested = completed.filter(
    (r) =>
      (r.kind === "draft" || r.kind === "candidate") &&
      (r.behaviorResult === "passed" || r.behaviorResult === "failed"),
  );
  const rate = (n: number, total: number) => (total ? n + "/" + total : "尚無");
  const metrics = [
    {
      label: "登記提案",
      value: rate(proposals.filter((r) => r.status === "proposed").length, proposals.length),
    },
    {
      label: "產出草稿",
      value: rate(drafts.filter((r) => r.status === "draft").length, drafts.length),
    },
    {
      label: "行為測試通過",
      value: rate(tested.filter((r) => r.behaviorResult === "passed").length, tested.length),
    },
  ];
  const issues = [
    "拒收 " + proposals.filter((r) => r.status === "invalid").length,
    "截斷 " + completed.reduce((n, r) => n + r.truncated, 0) + " 次",
    "逾時 " + completed.filter((r) => r.status === "timeout").length,
    "越界 " + completed.filter((r) => r.status === "scope").length,
  ];
  return {
    label: "最近 " + completed.length + " 輪已結束的工作",
    metrics,
    issues: issues.join(" · "),
    summary: metrics.map((m) => m.label + " " + m.value).join(" · "),
  };
}

export function presentImprovement(p: ImprovementProgress) {
  const state = progressStates[p.state];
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
    const checks = resultChecks(r);
    const decision = r.work?.replay?.decision;
    const status = decision
      ? { integrated: "已採用", alternative: "另稿獲選", unchanged: "保留原版" }[decision]
      : progressStates[r.status];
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
          description: describeTools(t.tools),
          tools: t.tools.join(" → "),
        }))
      : [
          { title: "角色", description: "", usage: "", tools: r.roles.join(" → ") },
          {
            title: "工具",
            description: describeTools(r.tools),
            usage: "",
            tools: r.tools.join(" → "),
          },
        ].filter((e) => e.tools);
    const diagnostics = "工具錯誤 " + r.toolErrors + " · 截斷 " + r.truncated;
    return {
      id: r.started,
      ...describeWork(r, status),
      kind: r.kind,
      variant: r.work?.variant,
      model: r.lane ? models[r.lane] : "模型未標示",
      pendingReview: !decision && r.review === "pending",
      time: time(r.started),
      title: areas[r.area] + " · " + kinds[r.kind],
      status,
      tone: decision ? (decision === "integrated" ? "success" : "muted") : progressTone(r.status),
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
  const workers = p.lanes?.length
    ? p.lanes.map((s) => scheduling(s, p.runs))
    : p.lane ||
        p.earliest ||
        p.health ||
        p.discoveries24h !== undefined ||
        p.remaining !== undefined ||
        p.lastSuccess
      ? [scheduling(p, p.runs)]
      : [];
  // A retired model may have recent receipts. Do not label it an active worker.
  const active = new Set(workers.map((worker) => worker.model));
  if (!active.size) {
    for (const run of p.runs) if (run.lane) active.add(models[run.lane]);
  }
  const label =
    Object.values(models)
      .filter((name) => active.has(name))
      .join(" / ") || "Glimmer";
  const missing = p.missing
    ? "最近 " +
      (p.runs.length + p.missing) +
      " 筆中有 " +
      p.missing +
      " 筆損壞，僅列出可驗證的紀錄。"
    : "";
  return {
    state,
    label,
    workers,
    quality: recentQuality(p.runs),
    note: workers.length ? "" : (waits[p.state] ?? ""),
    missing,
    pending: details.filter((row) => row.pendingReview),
    tone: progressTone(p.state),
    title: label + " · " + state,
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
    threads: groupWork(p.runs, details),
    details,
  };
}
