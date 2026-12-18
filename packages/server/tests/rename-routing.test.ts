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

it("[routing.conditions] separates instructions, denials, verification and read versus write requests", () => {
  const router = new ToolRouter();
  const route = (
    message: string,
    extra: Partial<ReturnType<typeof input>> & { verification?: string; steering?: string[] } = {},
  ) =>
    router.routeDeterministic({
      ...input(message),
      githubEnabled: true,
      hasMcpServers: true,
      ...extra,
    });
  for (const text of [
    "請不要使用 GitHub，僅解釋",
    "Do not use MCP or GitHub",
    "Example: `git log` and `mcp.call`",
    "Explain git diff without changes",
    "Do not refactor",
    "請說明 `move` 的用法",
    "範例：GitHub PR",
    "「重構、MCP、GitHub」",
    "\x60\x60\x60ts\nmove(); // GitHub\n\x60\x60\x60",
    "一般需求\n\n驗收條件\nGitHub PR",
  ]) {
    expect(route(text).activatedBundles, text).toEqual([]);
  }
  expect(
    route("修正錯誤", { verification: "GitHub PR, git blame, MCP, move" }).activatedBundles,
  ).toEqual([]);
  expect(route("檢查 GitHub issue #2", { steering: ["不用 GitHub"] }).activatedBundles).toEqual([]);
  expect(route("檢查 GitHub issue #2", { githubEnabled: false }).activatedBundles).toEqual([]);
  expect(route("透過 MCP 查詢", { hasMcpServers: false }).activatedBundles).toEqual([]);
  expect(route("重構資料層").toolNames).toContain("ast_rewrite");
  expect(route("檢查版本歷史與提交紀錄、定位競態條件和死鎖")).toMatchObject({
    activatedBundles: ["git-forensics", "reasoning"],
    recommendedProfile: "thorough",
  });
  const read = route("check GitHub issue #2 and git log");
  expect(read.toolNames).toContain("github.issue_read");
  expect(read.toolNames).toContain("git.log");
  expect(read.toolNames).not.toContain("github.pr_create");
  expect(read.toolNames).not.toContain("git.commit");
  expect(route("Commit the changes and create a GitHub PR").toolNames).toEqual(
    expect.arrayContaining(["git.commit", "github.pr_create"]),
  );
  expect(route("請建立 GitHub PR").toolNames).toContain("github.pr_create");
  expect(route("請提交修改，並建立 PR").toolNames).toEqual(
    expect.arrayContaining(["git.commit", "github.pr_create"]),
  );
  expect(route("一般工作", { taskTitle: "定位死鎖", steering: ["測試邊界"] }).signals).toEqual(
    expect.arrayContaining([
      { intent: "debug", negative: false, source: "task" },
      { intent: "verify", negative: false, source: "steering" },
    ]),
  );
});

it("[routing.fences] does not lose the real request after fenced acceptance examples or activate tools from criteria", () => {
  const route = (objective: string) =>
    new ToolRouter().routeDeterministic({
      ...input(objective),
      githubEnabled: true,
      hasMcpServers: true,
    });
  for (const fence of ["~~~", "\x60\x60\x60", "\x60\x60\x60\x60"]) {
    const text = [
      "review",
      fence + "md",
      "驗收條件:",
      "create a GitHub PR",
      "MCP",
      fence,
      "重構資料層",
    ].join("\r\n");
    expect(route(text).toolNames).toContain("ast_rewrite");
    expect(route(text).toolNames).not.toContain("github.pr_create");
    expect(route(text).activatedBundles).not.toContain("mcp");
  }
  for (const text of [
    "驗收條件：建立 GitHub PR",
    "## Acceptance criteria\ncreate a GitHub PR",
    "> 驗收條件\n> create a GitHub PR",
    "~~~js\ncreate a GitHub PR",
    "review\n驗收條件：\n建立 GitHub PR",
  ]) {
    expect(route(text).toolNames, text).not.toContain("github.pr_create");
  }
  expect(route("~~~MCP~~~\n重構資料層").toolNames).toContain("ast_rewrite");
  expect(route("~~~\nAcceptance criteria\n~~~\ncreate a GitHub PR").toolNames).toContain(
    "github.pr_create",
  );
  expect(route("~~~\nAcceptance criteria\n~~~\n請勿使用 GitHub").toolNames).not.toContain(
    "github.issue_read",
  );
});
