// SPDX-License-Identifier: Apache-2.0
import type { ImprovementRun, ImprovementWork } from "@scrapyard/protocol";

const topics: Record<NonNullable<ImprovementWork["topic"]>, [string, string]> = {
  "caption-crlf": [
    "修正換行符號造成的程式碼行數誤差",
    "檢查 Windows 換行與結尾空行，避免程式碼標題多算或少算一行。",
  ],
  "caption-cr": [
    "讓單獨的回車符也能正確分行",
    "有些貼上的程式碼只用 CR 分行，行數標示仍應符合原文。",
  ],
  "nonfinite-limit": [
    "避免無效預算干擾上下文壓縮",
    "檢查壓縮門檻遇到非有限數值時，能否保留正確的輸入預算。",
  ],
  "identifier-failure": [
    "找回只留下識別字的失敗紀錄",
    "檢查記憶索引是否漏掉只有識別字、沒有文字說明的失敗。",
  ],
  "unicode-clip": ["避免裁切時破壞完整字元", "檢查摘要邊界是否截斷需要兩個 UTF-16 單位的字元。"],
};
const targets: Record<NonNullable<ImprovementWork["target"]>, string> = {
  scriptLanguage: "辨認程式檔的語言",
  contextLines: "擷取符號周圍的程式碼",
  scriptGlobs: "比對程式檔路徑",
  findNamedDeclaration: "定位同名宣告",
  signatureLine: "定位函式簽名",
  nodeLabel: "標示儲存庫的節點",
  terms: "拆分中英文搜尋詞",
  rankCards: "排序相關記憶",
  finding: "保留可查詢的發現",
  cleanLog: "精簡工具紀錄",
  clip: "保留摘要邊界的文字",
  planInputWindow: "規劃輸入與摘要預算",
  estimateTokens: "估算輸入用量",
  completionWasCut: "辨認回覆是否截斷",
  triggerTokens: "判斷何時壓縮上下文",
  splitLines: "辨認差異中的換行",
  buildHunks: "組合修改區塊",
  characterOffset: "定位修改起點",
  adjustIndentation: "對齊修改區域的縮排",
  indent: "保留合併後的縮排",
  entityName: "辨認修改的程式結構",
  conversationHeading: "產生對話標題",
  codeCaption: "標示程式碼的語言與行數",
  describeRefinement: "說明輸入精簡結果",
  activationLabel: "顯示外掛啟用條件",
};
const aims = {
  client: "讓使用者看懂對話、程式位置與結果。",
  planning: "檢查壓縮時機、輸入用量與輸出預留。",
  editing: "檢查修改範圍、縮排與換行是否保持正確。",
  memory: "檢查長對話中的資訊能否完整找回。",
  search: "檢查搜尋結果與原始程式位置是否相符。",
  other: "這輪沒有留下可公開的工作目標。",
};
const scopeReasons: Record<NonNullable<ImprovementRun["scopeCategory"]>, string> = {
  "tool-unavailable": "要求的工具未授權，已攔下操作。",
  "invalid-arguments": "工具參數格式不符，已攔下操作。",
  "read-target": "讀檔目標與核准檔案不符，已攔下讀取。",
  "symbol-target": "符號查詢指向其他檔案，已攔下查詢。",
  "edit-target": "修改目標與核准檔案不符，已攔下寫入。",
  "edit-action": "僅允許更新既有檔案，已攔下操作。",
  "patch-format-or-headers": "修補格式或檔頭不符，已攔下寫入。",
  "role-or-arguments": "角色或參數不符，已攔下操作。",
};
export function scopeReason(r: ImprovementRun) {
  return r.status === "scope" && r.scopeCategory ? scopeReasons[r.scopeCategory] : "";
}
const failure = {
  length: "輸出到達上限，未採用不完整的提案。",
  envelope: "回應結構不完整，無法登記提案。",
  json: "回應無法解析為結構化提案。",
  shape: "回應格式不符合提案要求。",
  keys: "提案欄位不符。",
  "field-type": "欄位型別不符。",
  size: "欄位長度超出規格。",
  control: "提案含控制字元。",
  policy: "提案不符合執行規範。",
  degenerate: "無法分辨範例與預期結果。",
};
const toolLabels: Record<ImprovementRun["tools"][number], string> = {
  "coder.filesystem.read_file": "讀取原始檔",
  "coder.code_search.read_symbol": "定位程式符號",
  "coder.apply_patch": "提交局部修改",
  "verifier.filesystem.read_file": "重新讀取修改結果",
  "verifier.code_search.read_symbol": "核對修改的符號",
  "verifier.git.diff": "檢視修改差異",
  "verifier.git.status": "檢查工作樹狀態",
  other: "其他工具",
};
export function describeTools(tools: ImprovementRun["tools"]) {
  return tools.map((t) => toolLabels[t]).join("、");
}

export function describeWork(r: ImprovementRun, status: string) {
  const w = r.work;
  const replay = w?.replay;
  const action =
    r.kind === "discovery"
      ? "探索"
      : r.kind === "control"
        ? "對照"
        : r.kind === "candidate"
          ? "驗證"
          : r.kind === "draft"
            ? "試作"
            : "執行";
  const issue = w?.rejection ? failure[w.rejection] : "";
  const size =
    w?.added !== undefined && w.removed !== undefined
      ? "+" + w.added + " −" + w.removed + " 行"
      : "";
  const changes = [
    w?.variant ? "版本 " + w.variant : "",
    w?.hunks === undefined ? "" : w.hunks + " 個修改區塊",
    size,
  ]
    .filter(Boolean)
    .join(" · ");
  let reason = "";
  if (replay)
    reason = {
      integrated: "回放修正了原版失敗的案例，這份修改已整合。",
      alternative: "回放通過，維護者已選用另一份修改。",
      unchanged: "原版已通過全部案例，保留原有實作。",
    }[replay.decision];
  else if (issue) reason = issue;
  else if (r.status === "running") {
    reason =
      r.stage === "verifier"
        ? "正在核對修改內容和允許範圍。"
        : r.stage === "coder"
          ? "正在隔離工作樹內試作。"
          : r.kind === "discovery"
            ? "正在尋找可重現的案例。"
            : "工作仍在執行。";
  } else if (r.status === "timeout") reason = "模型未在時限內回應。";
  else if (r.status === "scope")
    reason = scopeReason(r) || "工作樹或修改範圍檢查未通過，已停止交付。";
  else if (r.status === "invalid" && r.truncated) reason = failure.length;
  else if (r.status === "proposed")
    reason = w?.target
      ? "針對 " +
        w.target +
        " 登記" +
        (w.mode === "fix" ? "修正" : w.mode === "feature" ? "功能" : "") +
        "提案。"
      : "已登記提案。";
  else if (r.status === "skip") reason = "這次探索沒有提出修改。";
  else if (r.status === "duplicate") reason = "已找到相同提案，沒有重複派工。";
  else if (r.status === "incomplete") {
    const observations = [
      r.truncated ? r.truncated + " 次輸出截斷" : "",
      r.toolErrors ? r.toolErrors + " 次工具錯誤" : "",
    ].filter(Boolean);
    reason =
      (w?.changed ? "已檢出修改，" : "") +
      "本輪未完成" +
      (observations.length ? "，記錄到 " + observations.join("、") : "") +
      "。";
  } else if (r.status === "unverified") reason = "沒有取得足夠的驗證證據，保留本次嘗試。";
  else if (r.integration === "integrated") reason = "這份修改已整合。";
  else if (r.review === "rejected") reason = "審查未採用這份修改。";
  else if (w?.checked === false) reason = "送交的版本與檢視版本不同，需要重新核對。";
  else if (r.syntax === false) reason = "語法檢查未通過，需修正後再驗證。";
  else if (r.boundary === false) reason = "修改範圍檢查未通過，需重新核對變更。";
  else if (r.behaviorResult === "failed") reason = "行為測試未通過，實際結果與預期不符。";
  else if (r.behaviorResult === "passed") reason = "行為測試已通過。";
  else if (r.status === "draft")
    reason = w?.changed ? "已產生候選修改，仍需驗證行為。" : "已留下試作紀錄，行為尚未證實。";
  else if (r.kind === "control") reason = "用固定案例檢查代理表現，不計入功能改善。";
  else reason = status + "。";
  const inspection =
    w?.checked === true
      ? "檢視版本與交付內容一致。"
      : w?.checked === false
        ? "檢視版本與交付內容不符。"
        : "";
  const trace = [
    r.truncated > 0 ? "有 " + r.truncated + " 次輸出被截斷。" : "",
    r.toolErrors > 0 ? "有 " + r.toolErrors + " 次工具錯誤，請核對最後結果。" : "",
    w?.changed === true ? "已檢出實作差異。" : w?.changed === false ? "未檢出實作差異。" : "",
    !replay &&
    r.syntax === true &&
    r.boundary === true &&
    (r.behaviorResult === "not-run" || r.behavior === false)
      ? "語法與範圍都通過，仍缺少重現案例的實測結果。"
      : "",
    r.behaviorResult === "passed" && r.review === "pending"
      ? "已有行為測試結果，仍需維護者決定是否採用。"
      : "",
  ].filter(Boolean);
  return { action, reason, changes, inspection, trace };
}

type Row = ReturnType<typeof describeWork> & {
  id: number;
  model: string;
  title: string;
  status: string;
  lines: string[];
};
const trouble = new Set<ImprovementRun["status"]>([
  "scope",
  "invalid",
  "unverified",
  "unavailable",
  "timeout",
  "incomplete",
  "worker-error",
  "model",
  "isolation",
  "missing-edit",
  "too-large",
  "mismatch",
  "interrupted",
  "budget",
  "endpoint",
]);
function blocked(r: ImprovementRun) {
  return (
    trouble.has(r.status) ||
    r.behaviorResult === "failed" ||
    r.syntax === false ||
    r.boundary === false ||
    r.review === "rejected" ||
    r.work?.checked === false
  );
}

function problem(r: ImprovementRun, fallback: string) {
  if (r.review === "rejected") return "審查退回";
  if (r.behaviorResult === "failed") return "行為測試失敗";
  if (r.work?.checked === false) return "版本不符";
  if (r.syntax === false) return "語法錯誤";
  if (r.boundary === false) return "範圍不符";
  if (r.work?.rejection === "length" || (r.status === "invalid" && r.truncated)) return "輸出截斷";
  return fallback;
}

function distinctChanges(runs: ImprovementRun[]) {
  return new Set(runs.flatMap((r) => (r.work?.variant ? [r.work.variant] : []))).size;
}

export function groupWork<T extends Row>(runs: ImprovementRun[], details: T[]) {
  const groups = new Map<string, { raw: ImprovementRun; row: T }[]>();
  for (const [i, raw] of runs.entries()) {
    const id = raw.work?.thread ?? "run-" + raw.started;
    const group = groups.get(id) ?? [];
    group.push({ raw, row: details[i]! });
    groups.set(id, group);
  }
  return Array.from(groups, ([id, group]) => {
    const latest = group[0]!;
    const entries = group.map((item) => item.raw);
    const topic = entries.find((r) => r.work?.topic)?.work?.topic;
    const target = entries.find((r) => r.work?.target)?.work?.target;
    const area = latest.row.title.split(" · ")[0]!;
    const title = topic ? topics[topic][0] : target ? targets[target] : latest.row.title;
    const summary = topic
      ? topics[topic][1]
      : latest.raw.kind === "control"
        ? "以固定案例核對結果，不會修改正式專案。"
        : target
          ? aims[latest.raw.area]
          : "這輪沒有記錄具體目標，僅顯示可核對的操作。";
    const accepted = entries.some(
      (r) => r.integration === "integrated" || r.work?.replay?.decision === "integrated",
    );
    const active = latest.raw.status === "running";
    const attention = !accepted && entries.some(blocked);
    const alert = attention && blocked(latest.raw) ? problem(latest.raw, latest.row.status) : "";
    const eligible = entries.filter((r) => !blocked(r) && r.kind !== "control");
    const pending = !accepted && eligible.some((r) => !r.work?.replay && r.review === "pending");
    const proposed = entries.some((r) => r.kind === "discovery" && r.status === "proposed");
    const drafts = eligible.filter(
      (r) => r.kind === "draft" && r.status === "draft" && !r.work?.replay,
    );
    const replay = entries.find((r) => r.work?.replay)?.work?.replay;
    const passed = eligible.some((r) => r.behaviorResult === "passed");
    const verified = eligible.some((r) => r.behaviorResult === "passed" && r.review === "approved");
    const versions = distinctChanges(entries);
    const signal = alert && group.length > 1 ? "最近一輪" + alert : alert;
    const attempts = group.filter(({ raw }) => raw.kind === "draft").reverse();
    const candidate =
      drafts.length === 1 && attempts.length > 1
        ? attempts.findIndex(({ raw }) => raw === drafts[0])
        : -1;
    const verify =
      candidate >= 0
        ? "用重現案例驗證第 " + (candidate + 1) + " 稿（" + attempts[candidate]!.row.model + "）"
        : "以重現案例驗證候選修改";
    const closed =
      !active && !accepted && !attention && !pending && !drafts.length && !passed && replay;
    const stage = accepted ? 4 : passed || closed ? 3 : drafts.length ? 2 : proposed ? 1 : 0;
    const next = active
      ? "等候本輪結果"
      : accepted
        ? "已整合，保留回歸測試"
        : verified
          ? "核對採用紀錄"
          : passed
            ? "交由維護者審查"
            : drafts.length
              ? distinctChanges(drafts) > 1
                ? "比對不同版本，補行為測試"
                : verify
              : attention
                ? "檢查未通過的步驟"
                : proposed
                  ? "在隔離工作樹試作"
                  : latest.raw.kind === "control"
                    ? "保留對照結果"
                    : "等待後續紀錄";
    const status = active
      ? "執行中"
      : accepted
        ? "已採用"
        : verified
          ? "已核准"
          : passed
            ? "已驗證"
            : drafts.length
              ? "待驗證"
              : attention
                ? "需處理"
                : proposed
                  ? "已提案"
                  : latest.row.status;
    const tone = active
      ? "active"
      : accepted || passed
        ? "success"
        : attention && !drafts.length
          ? "error"
          : "attention";
    const models = Array.from(new Set(group.map((item) => item.row.model))).join("、");
    const tokens = entries.reduce((sum, r) => sum + r.tokens, 0);
    const requests = entries.reduce((sum, r) => sum + r.requests, 0);
    return {
      id,
      title,
      area,
      summary,
      signal,
      target: target ?? "",
      closedWithoutAdoption: Boolean(closed),
      next: closed ? "保留回放結果及回歸案例" : next,
      status: closed ? (closed.decision === "unchanged" ? "保留原版" : "另稿獲選") : status,
      tone: closed ? "muted" : tone,
      stage,
      proposed,
      pending,
      attention,
      versions,
      models,
      tokens,
      requests,
      runs: group.map((item) => item.row),
    };
  });
}
