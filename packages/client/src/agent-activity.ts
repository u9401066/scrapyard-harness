// SPDX-License-Identifier: Apache-2.0
import type { AgentRunRecord, RunActivity, RunActivityEvent, TaskRoute } from "@scrapyard/protocol";
export type AgentActivityEvent = {
  seq: number;
  at: string;
  label: string;
  detail: string;
  tone: "active" | "success" | "error" | "muted" | "attention";
};
export type AgentActivityRow = {
  id: string;
  parentId: string | null;
  name: string;
  role: string;
  status: string;
  tone: AgentActivityEvent["tone"];
  task: string;
  summary: string;
  usage: string;
  verdict: string;
  messages: string[];
  events: AgentActivityEvent[];
  omitted: number;
};
export type AgentActivityGroup = {
  omitted: number;
  key: string;
  anchor: number | null;
  label: string;
  summary: string;
  runs: AgentActivityRow[];
};
const roleNames = {
  orchestrator: "主代理",
  explorer: "探索者",
  coder: "實作者",
  verifier: "驗證者",
  custom: "自訂代理",
};
const focusNames = {
  api: "入口與公開介面",
  data: "相依關係與資料流",
  tests: "測試與重現條件",
  safety: "修改範圍與回歸風險",
};
const clock = new Intl.DateTimeFormat("zh-TW", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const labels: Record<RunActivityEvent["kind"], [string, AgentActivityEvent["tone"]]> = {
  dispatched: ["收到任務", "active"],
  requested: ["請求工具", "muted"],
  started: ["開始執行工具", "active"],
  succeeded: ["工具成功回傳", "success"],
  failed: ["工具執行失敗", "error"],
  blocked: ["攔下重複失敗的呼叫", "attention"],
  guidance: ["收到預排指引", "active"],
  recovered: ["已回收逾時的執行", "attention"],
  checkpoint: ["已建立檢查點", "success"],
  completed: ["已回報結果", "success"],
  reviewed: ["審查通過", "success"],
  rejected: ["本輪未通過", "error"],
  interrupted: ["執行遇到問題", "error"],
  truncated: ["輸出達到上限", "attention"],
  retry: ["開始修復", "attention"],
};
const purposes: Partial<Record<NonNullable<RunActivityEvent["tool"]>, string>> = {
  "filesystem.read_file": "讀取檔案",
  "filesystem.list_dir": "列出目錄",
  "filesystem.move": "移動檔案",
  "code_search.search": "搜尋程式碼",
  "code_search.read_symbol": "讀取程式符號",
  "code_search.symbol_nav": "定位程式符號",
  "code_search.repo_map": "檢視專案結構",
  apply_patch: "套用修改",
  "git.diff": "檢視差異",
  "git.status": "檢查工作樹",
  "terminal.exec": "執行指令",
  "terminal.session": "操作終端",
  code_hygiene: "檢查程式碼品質",
  lsp_check: "檢查診斷",
  lsp_refactor: "語意重構",
  ast_rewrite: "結構化改寫",
  "skills.activate": "啟用技能",
};
function tool(name: NonNullable<RunActivityEvent["tool"]>) {
  if (name === "other") return "其他工具";
  return purposes[name] ? purposes[name] + " · " + name : name;
}

function formatEvent(
  event: RunActivityEvent,
  names: Map<string, string>,
  parent: string,
): AgentActivityEvent {
  const [label, tone] = labels[event.kind];
  let detail = event.tool ? tool(event.tool) : "";
  if (event.calls) {
    detail = event.calls.map((c) => tool(c.tool) + (c.revoked ? "（已撤權）" : "")).join("、");
    if (event.count && event.count > event.calls.length) detail += " 等 " + event.count + " 次請求";
  }
  if (event.kind === "guidance" && event.count) detail = event.count + " 則指引已送達本輪";
  if (event.kind === "dispatched") {
    const sources = event.sources?.flatMap((id) => (names.has(id) ? [names.get(id)!] : [])) ?? [];
    detail = [
      parent ? parent + " 指派" : "",
      sources.length ? "附上 " + sources.join("、") + " 的探索摘要" : "",
    ]
      .filter(Boolean)
      .join("，");
  }
  return { seq: event.seq, at: clock.format(event.at), label, detail, tone };
}
function progress(
  run: AgentRunRecord,
  activity: RunActivity,
): Pick<AgentActivityRow, "status" | "tone" | "verdict"> {
  const result = activity.events.findLast((e) =>
    ["completed", "reviewed", "rejected"].includes(e.kind),
  );
  if (run.status === "failed" || result?.kind === "rejected")
    return {
      status: "未通過",
      tone: "error",
      verdict: result ? "本次結果未通過，請核對檢查紀錄。" : "執行失敗，沒有收到完整的結果。",
    };
  if (run.status === "running" && !result)
    return { status: "執行中", tone: "active", verdict: "等待代理回報。" };
  if (result?.kind === "reviewed")
    return {
      status: "已完成",
      tone: "success",
      verdict: "代理審查通過。行為測試與合併狀態需另外核對。",
    };
  return {
    status: "已完成",
    tone: result ? "success" : "muted",
    verdict: result ? "已回報結果，沒有獨立驗收結論。" : "執行已結束，沒有可核對的回報。",
  };
}

export function presentAgentActivity(route?: TaskRoute | null): AgentActivityGroup[] {
  if (!route?.agentActivity?.runs.length) return [];
  const { runs, omitted } = route.agentActivity;
  const names = new Map<string, string>();
  const actors = new Map<string, AgentRunRecord>();
  const counts = new Map<string, number>();
  for (const actor of route.agentRuns) {
    if (actor.sessionId !== route.sessionId) continue;
    const n = (counts.get(actor.role) ?? 0) + 1;
    counts.set(actor.role, n);
    actors.set(actor.id, actor);
    names.set(actor.id, roleNames[actor.role] + (actor.role === "orchestrator" ? "" : " " + n));
  }
  const tasks = new Map(route.steps.map((t) => [t.id, t.title]));
  const groups = new Map<number | null, AgentActivityGroup>();
  for (const activity of runs) {
    const { id, anchor, attempt } = activity;
    const actor = actors.get(id);
    if (!actor || actor.role === "orchestrator") continue;
    const group = groups.get(anchor) ?? {
      key: route.sessionId + "/" + (anchor ?? "start"),
      anchor,
      omitted: groups.size ? 0 : omitted,
      label: "",
      summary: "",
      runs: [] as AgentActivityRow[],
    };
    groups.set(anchor, group);
    const parentId = actor.parentRunId && actors.has(actor.parentRunId) ? actor.parentRunId : null;
    const parent = (parentId && names.get(parentId)) || "";
    const title = activity.taskId ? tasks.get(activity.taskId) : undefined;
    const focus = activity.focus ? focusNames[activity.focus] : "";
    const model = /glimmer/i.test(actor.modelId)
      ? "Glimmer"
      : /inkling/i.test(actor.modelId)
        ? "Inkling"
        : /1214/.test(actor.modelId)
          ? "DS1214"
          : "";
    const tokens = actor.promptTokens + actor.completionTokens;
    const usage = [
      model,
      actor.wallTimeMs ? (actor.wallTimeMs / 1000).toFixed(1) + " 秒" : "",
      tokens ? tokens.toLocaleString("en-US") + " tokens" : "",
      actor.cachedTokens ? "快取 " + actor.cachedTokens.toLocaleString("en-US") : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const events = activity.events.map((e) => formatEvent(e, names, parent));
    const messages = activity.events.flatMap((e) => {
      const receiver = names.get(id)!;
      if (e.kind === "guidance" && e.count) return [receiver + " 收到 " + e.count + " 則預排指引"];
      if (e.kind !== "dispatched") return [];
      const sources = e.sources?.flatMap((source) =>
        names.has(source) ? [names.get(source)!] : [],
      );
      return sources?.length ? [receiver + " 的任務附有 " + sources.join("、") + " 的摘要"] : [];
    });
    const hasTool = activity.events.some((e) => e.tool || e.calls?.length);
    const returned = activity.events.filter((e) => e.kind === "succeeded").length;
    const errors = activity.events.filter((e) => e.kind === "failed").length;
    const brief = [
      attempt ? "第 " + attempt + " 次嘗試" : "",
      returned ? "工具成功回傳 " + returned + " 次" : "",
      errors ? "工具錯誤 " + errors + " 次" : "",
      !hasTool && actor.status !== "running" ? "沒有逐工具紀錄" : "",
    ].filter(Boolean);
    group.runs.push({
      id,
      parentId,
      name: names.get(id)!,
      role: actor.role,
      task:
        [focus, title].filter(Boolean).join(" · ") ||
        {
          explorer: "探索工作範圍",
          coder: "試作候選修改",
          verifier: "檢查執行結果",
          custom: "執行指派工作",
        }[actor.role],
      summary: brief.join(" · "),
      usage,
      ...progress(actor, activity),
      messages,
      events,
      omitted: activity.omitted,
    });
  }
  for (const group of groups.values()) {
    group.label =
      group.runs.length <= 2
        ? group.runs.map((r) => r.name).join("、")
        : group.runs.length + " 位子代理";
    const active = group.runs.filter((r) => r.tone === "active").length;
    const failed = group.runs.filter((r) => r.tone === "error").length;
    group.summary =
      [active ? active + " 位執行中" : "", failed ? failed + " 位未通過" : ""]
        .filter(Boolean)
        .join(" · ") || "已完成";
  }
  return [...groups.values()];
}
