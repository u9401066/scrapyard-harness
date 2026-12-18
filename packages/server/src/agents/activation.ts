// SPDX-License-Identifier: Apache-2.0
import type { ActivationIntent, ActivationTrace } from "@scrapyard/protocol";

type Instructions = { objective: string; taskTitle: string; steering?: readonly string[] };
const patterns: Record<ActivationIntent, RegExp> = {
  search: /\b(search|locate|find|lookup|explore)\b|搜尋|尋找|查找|定位|檢索|找出/i,
  change:
    /\b(fix|implement|add|rename|refactor|rewrite|migrate|move|codemod|extract|reorganize|patch)\b|修復|修正|新增|實作|重新命名|更名|改名|重構|改寫|搬移|遷移/i,
  verify: /\b(test[s]?|verify|review|check|lint|build|validation)\b|測試|驗證|審查|檢查|建置/i,
  debug:
    /\b(root cause|debug|hypothesis|critique|race condition|deadlock|architecture|prove|derive|formula)\b|根因|除錯|偵錯|競態條件|死鎖|架構分析|架構設計|競態|推導/i,
  git: /\b(git|commit|blame|history|bisect|regression|branch|diff|changelog)\b|版本歷史|版本紀錄|版本記錄|提交變更|提交修改|提交紀錄|提交記錄|查分支|比對分支|回歸追蹤/i,
  github: /\b(github|pull request|\bpr\b|issue\s*#?\d+|ci checks?)\b|拉取請求|合併請求/i,
  goals:
    /\b(sub-?goal|goal mode|living goal|revise goal|acceptance criteria)\b|子目標|目標模式|調整目標/i,
  terminal:
    /\b(dev server|watch mode|interactive|pty|repl|tail -f|daemon|terminal|shell)\b|開發伺服器|互動終端|終端機|監看模式/i,
  mcp: /\b(mcp|pubmed|nsforge|asset-aware|formula|derivation|citation|pdf|docx|pptx|zotero)\b|文獻檢索|引用文獻/i,
};
const restricted =
  /(?:不要|請勿|禁止|不得|避免|不必|不需(?:要)?|不用|無需|不使用|別用|只解釋|僅解釋|解釋|說明如何|如何使用|範例|例如|\b(?:no|not|never|avoid|without|don['’]t|example|explain|how to)\b)/i;

// A negative mention wins for the same intent across the whole instruction.
// Only bounded labels leave this function. Verification and tool output are not instructions.
export function instructionProse(text: string) {
  // Hide examples before recognizing section boundaries. Only a matching
  // fence of at least the opening length ends a fenced example.
  const lines: string[] = [];
  let fence = "";
  for (const line of text.split(/\r?\n/)) {
    const mark = /^\s*(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark?.[1]?.startsWith(fence) && !mark[2]?.trim()) fence = "";
      continue;
    }
    if (mark?.[1]) {
      if (!mark[2]?.includes(mark[1])) fence = mark[1];
      else lines.push(line);
      continue;
    }
    if (/^\s*>/.test(line)) continue;
    lines.push(line);
  }
  return lines
    .join("\n")
    .replace(
      /\x60{3}[\s\S]*?(?:\x60{3}|$)|~~~[\s\S]*?(?:~~~|$)|\x60[^\x60\n]*\x60|「[^」]*」|“[^”]*”|"[^"\n]*"/g,
      " ",
    )
    .split(/^[ \t]*(?:#{1,6}[ \t]+)?(?:驗收條件|acceptance criteria)[ \t]*(?:[:：]|$)/im, 1)[0]!;
}
export function activationSignals(input: Instructions): ActivationTrace["signals"] {
  const result = new Map<ActivationIntent, ActivationTrace["signals"][number]>();
  function scan(text: string, source: "objective" | "task" | "steering") {
    const prose = instructionProse(text);
    for (const part of prose.split(/[,，。;；!！?？\n]|\.\s+|\bbut\b|但是/iu)) {
      const negative = restricted.test(part);
      for (const intent of Object.keys(patterns) as ActivationIntent[]) {
        if (!patterns[intent].test(part)) continue;
        if (!result.get(intent)?.negative) result.set(intent, { intent, source, negative });
      }
    }
  }
  scan(input.objective, "objective");
  if (input.taskTitle !== input.objective) scan(input.taskTitle, "task");
  for (const text of input.steering ?? []) scan(text, "steering");
  return [...result.values()];
}
// A mention of history or a pull request alone only selects read tools.
export function requestedWrite(input: Instructions, tool: string) {
  if (tool !== "git.commit" && tool !== "github.pr_create") return true;
  const pattern =
    tool === "git.commit"
      ? /(?:^|[,.!，。；]|\band\b|\bthen\b)\s*(?:please\s+)?(?:git\s+)?commit\b|(?:請|並|然後|直接|執行|^)(?:幫我)?(?:提交(?:變更|修改|程式碼)|\s*git commit\b)/i
      : /\b(?:create|open|raise|submit|file)\s+(?:(?:a|the|new|draft|github)\s+)*(?:pr|pull request)\b|(?:建立|開啟|提交|發起|開一個)\s*(?:一個)?(?:草稿)?\s*(?:GitHub\s*)?(?:PR\b|拉取請求|合併請求)/i;
  return [input.objective, input.taskTitle, ...(input.steering ?? [])].some((text) =>
    instructionProse(text)
      .split(/\n/)
      .some((line) => pattern.test(line) && !restricted.test(line)),
  );
}
export function signaled(signals: ActivationTrace["signals"], intent: ActivationIntent) {
  return signals.some((s) => s.intent === intent && !s.negative);
}
