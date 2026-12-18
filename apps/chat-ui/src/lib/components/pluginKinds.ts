// SPDX-License-Identifier: Apache-2.0
import Box from "~icons/lucide/box";
import Code from "~icons/lucide/code-xml";
import Git from "~icons/lucide/git-branch";
import Memory from "~icons/lucide/layers-3";
import Spark from "~icons/lucide/lightbulb";
import Search from "~icons/lucide/search";
import Shield from "~icons/lucide/shield-check";

import Goal from "~icons/lucide/target";
import Terminal from "~icons/lucide/terminal";
import Workflow from "~icons/lucide/workflow";
export const kinds = new Map([
	["scrapyard-context", { label: "上下文管理", icon: Memory }],
	["scrapyard-code-hygiene", { label: "程式碼品質檢查", icon: Shield }],
	["scrapyard-code-mutate", { label: "結構化程式碼修改", icon: Code }],
	["scrapyard-code-search", { label: "程式碼搜尋", icon: Search }],
	["scrapyard-core", { label: "核心工具", icon: Box }],
	["scrapyard-git-workflow", { label: "Git 工作流程", icon: Git }],
	["scrapyard-github", { label: "GitHub 整合", icon: Git }],
	["scrapyard-goal-mode", { label: "目標管理", icon: Goal }],
	["scrapyard-lsp-verify", { label: "語言服務驗證", icon: Shield }],
	["scrapyard-reasoning-assist", { label: "推理輔助", icon: Spark }],
	["scrapyard-smart-terminal", { label: "終端機", icon: Terminal }],
	["scrapyard-structural-review", { label: "結構審查", icon: Workflow }],
	["scrapyard-toon", { label: "TOON 訊息編碼", icon: Code }],
]);
