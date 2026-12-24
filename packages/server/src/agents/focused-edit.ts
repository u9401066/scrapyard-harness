// SPDX-License-Identifier: Apache-2.0
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import type { KernelTurn } from "@scrapyard/kernel";
import { portableProjectPath, type Session } from "@scrapyard/protocol";
import { isSensitiveFile } from "../code-search/workspace.js";
import { unsafe } from "../context/evidence.js";
import type { AgentToolDescriptor } from "../model/types.js";
import type { ToolPolicy } from "../policy.js";

// The planner's title often omits the requested value or a negative constraint.
// Only pass a complete, non-duplicated objective to the one task it describes.
export function approvedObjective(plan: Session["plan"], title: string) {
  const value = plan?.objective.trim();
  if (
    !plan ||
    plan.tasks.length !== 1 ||
    plan.tasks[0]?.title !== title ||
    !value ||
    value.length > 2048 ||
    unsafe(value) ||
    title.includes(value)
  )
    return;
  return value;
}

const read = "filesystem.read_file";
const patch = "apply_patch";
const named =
  /(?:^|[\s(\x60"'，。])((?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.[a-zA-Z]\w{0,10})(?=$|[\s):，。、,;!?\x60"']|\.(?:\s|$))/gu;

export function focusedPath(
  objective: string,
  title: string,
  verification: string,
  policy: ToolPolicy,
) {
  const text = [objective, title, verification].join("\n");
  if (
    /\b(?:do not|don't|never|avoid|without)\s+(?:change|update|edit|write|modify|patch)\b(?! (?:any )?other\b)|(?:不要|禁止|不得|勿)(?:修改|改動|更新|寫入)(?!其他)/iu.test(
      text,
    )
  )
    return;
  if (
    text.length > 4096 ||
    /(?:\b(?:rename|create|delete|remove|move|install|migrate|refactor|review|audit|readonly|read-only|example|skill|mcp)\b|新增|建立|刪除|移動|更名|重新命名|範例|唯讀|只讀|重構|不要讀|勿讀|不讀取|(?:do not|don't|never|avoid)\s+(?:open|read|inspect)|\.\.[/\\]|:\/\/|[*?][./])/iu.test(
      text,
    )
  )
    return;
  // One named file does not imply one operation. A prerequisite search or
  // inspection must happen before the edit, even if the title omits it.
  const directEdit =
    /^\s*(?:(?:(?:please|only|just)\s+)*(?:correct|replace|change|fix|edit|update|adjust)\b|請?只?(?:修改|修復|修正|更新|替換|調整))/iu;
  if (
    !directEdit.test(objective) ||
    !directEdit.test(title) ||
    /\b(?:(?:check|inspect|search|find|research|read)(?:ing)?|(?:investigat|explor|compar|analy[zs])(?:e|ing)|scan(?:ning)?|run(?:ning)?)\b|檢查|查詢|搜尋|尋找|調查|比對|研究|分析|讀取|執行/iu.test(
      objective + "\n" + title,
    )
  )
    return;
  const names = (s: string) => [...s.matchAll(named)].map((m) => m[1]);
  const target = names(title)[0];
  if (
    !target ||
    !names(objective).includes(target) ||
    new Set(names(text)).size !== 1 ||
    !portableProjectPath(target) ||
    isSensitiveFile(target) ||
    unsafe(target)
  )
    return;
  if ([read, patch].some((name) => policy.evaluatePermission(name, target).action !== "allow"))
    return;
  return target;
}

export async function smallSource(root: string, file: string) {
  if (!portableProjectPath(file)) return false;
  let full = root;
  try {
    if ((await realpath(root)) !== root) return false;
    const parts = file.split("/");
    for (const part of parts.slice(0, -1)) {
      full = path.join(full, part);
      if (!(await lstat(full)).isDirectory()) return false;
    }
    full = path.join(root, file);
    const info = await lstat(full);
    return (
      info.isFile() &&
      info.nlink === 1 &&
      info.size > 0 &&
      info.size <= 4096 &&
      (await realpath(full)) === full
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export function editPhase(
  target: string | undefined,
  turn: KernelTurn,
  available: AgentToolDescriptor[],
) {
  if (
    !target ||
    turn.steering?.length ||
    turn.artifacts.forceAnswerNow ||
    !available.some((d) => d.name === patch && !d.readOnly)
  )
    return;
  const source = available.find((d) => d.name === read && d.readOnly && d.group === "filesystem");
  if (!source) return;
  if (!turn.observations.length) return { stage: "read" as const, tools: [source] };
  const [first] = turn.observations;
  if (
    turn.observations.length !== 1 ||
    first?.name !== read ||
    !first.ok ||
    first.arguments?.path !== target ||
    typeof first.output !== "string" ||
    !first.output.trim() ||
    Buffer.byteLength(first.output) > 4096 ||
    unsafe(first.output)
  )
    return;
  // Only this turn is focused. Reading another dependency or encountering a
  // failed write restores the full authorized selection on the following turn.
  return {
    stage: "edit" as const,
    tools: available.filter((t) => t.name === read || t.name === patch),
  };
}
