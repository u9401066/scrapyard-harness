// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import { ToolRouter } from "../src/agents/tool-router.js";

const coder = new AgentDefinitionRegistry().forRole("coder");
const input = (objective: string) => ({
  definition: coder,
  objective,
  taskTitle: objective,
  githubEnabled: false,
  hasMcpServers: false,
});

// Preserve the eight counterexamples from the first live rename experiment.
const original: [string, boolean][] = [
  ["把計費函式重新命名為 totalFee 並更新引用", true],
  ["請把舊函式更名為 totalFee", true],
  ["Rename this exported helper and update all imports", true],
  ["只修改註解，不要重新命名任何函式", false],
  ["請勿重新命名任何函式，只修正空值處理", false],
  ["只解釋如何重新命名函式，不修改檔案", false],
  ["修正日期格式", false],
  ["Do not rename the function. Fix its return value only.", false],
];
const extra: [string, boolean][] = [
  ["將 `fetchOne` 改名為 `loadOne`，不要動字串", true],
  ["將類別 LogEntry 更名為 HistoryEntry", true],
  ["請把欄位 userId 重新命名成 accountId", true],
  ["Please rename loadData to loadOrders", true],
  ["不需要更名，只調整型別", false],
  ["說明如何把 foo 改名為 bar", false],
  ["請勿 rename 此函式", false],
  ["Don't rename this export", false],
  ["How do I rename this helper?", false],
  ["Fix the test in rename.ts for fs.rename()", false],
  ["修正 `rename` 事件遺失的錯誤", false],
];
describe("rename intent", () => {
  it.each([...original, ...extra])("routes %s", async (objective, expected) => {
    const result = await new ToolRouter().route(input(objective));
    expect(result.toolNames.includes("lsp_refactor")).toBe(expected);
    if (!expected) expect(result.toolNames).not.toContain("ast_rewrite");
  });
  it("only adds the existing LSP tool for Chinese symbol renames, respecting the role allowlist", async () => {
    const router = new ToolRouter();
    const task = input("重新命名匯出的函式");
    const base = await router.route(input("修正日期格式"));
    const choice = await router.route(task);
    expect(choice.toolNames.filter((name) => !base.toolNames.includes(name))).toEqual([
      "lsp_refactor",
    ]);
    expect(
      (
        await router.route({
          ...task,
          definition: { ...coder, toolNames: ["filesystem.read_file"] },
        })
      ).toolNames,
    ).toEqual(["filesystem.read_file"]);
  });
  it("keeps verification prose and a generated task title from reversing a user restriction", async () => {
    const router = new ToolRouter();
    const task = input("修正空值問題");
    expect(
      (await router.route({ ...task, verification: "Rename the helper" })).toolNames,
    ).not.toContain("lsp_refactor");
    expect(
      (await router.route({ ...input("不要重新命名"), taskTitle: "Rename foo" })).toolNames,
    ).not.toContain("lsp_refactor");
    expect(
      (await router.route({ ...input("Rename foo"), steering: ["先不要更名"] })).toolNames,
    ).not.toContain("lsp_refactor");
  });
});
