# Public references and clean-room adaptation policy

The `web_client` entry in `upstreams.yaml` records the authorized Apache-2.0
Hugging Face Chat UI source in `apps/chat-ui`. Its license and change notices
travel with the app. The `mobile_ui` entry covers MIT-licensed Orca mobile
code and supporting utilities. See the [file-level provenance](../apps/chat-ui/src/lib/orca-mobile/README.md).
The following rules apply to the `references` entries.
Every runtime component under `packages/` is independently implemented in
TypeScript and licensed with this project under Apache-2.0.

## 每個零件的五項紀錄

[upstreams.yaml](upstreams.yaml) 是整合清單。以一個可辨識的零件或工作流程為單位，涵蓋實際取用的功能、已檢視的相關操作與已知限制。一般間接相依的解析版本由根目錄鎖檔管理。單純研究的想法可以先記在下方，採用時再附上版本與測試。登記參考來源不授予複製權限。

| 項目     | 寫入清單的內容                                                                                                                   | 審查時要看什麼                                                                                                 |
| -------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 來源     | `name`、`repository`、`revision` 或 `package` 與 `version`、`license`、`source_policy`、`extraction_scope`、`current_adaptation` | 固定到 40 位 commit 或實際解析的套件版本。授權、NOTICE、取用範圍和本地路徑一致                                 |
| 契約     | `contract` 的 `input`、`output`、`roles`、`permissions`                                                                          | 誰能送出、誰執行、在哪裡拒絕越權操作                                                                           |
| 能力清單 | `capabilities` 每個 ID 的 `upstream` 與 `retained`                                                                               | 分開寫上游操作和本地可重現的結果，包含錯誤處理                                                                 |
| 缺口清單 | `gaps` 每個 ID 的 `difference` 和 `acceptance`                                                                                   | 寫清楚沒搬的部分、刻意不同的行為，以及怎樣才算補齊。沒有已知差異時填 `gaps: {}` 並以 `gap_review` 說明核對範圍 |
| 回歸測試 | 每項能力的 `tests` 陣列                                                                                                          | 使用唯一、穩定的案例 ID。缺少、跳過或未通過都得修正                                                            |

### 新增或升級零件

1. 核對取用方式。兩個 UI 匯入分別使用 `web_client` 和 `mobile_ui`。使用 npm 套件的整合可參考 `runtime_dependencies` 的 TOON。獨立實作放在 `references`，可照下列現有案例填寫。官方 MCP SDK 的多個套件版本另記在 `packages`。
2. 比較上次與本次上游版本，走過正常、拒絕、失敗及恢復路徑。對照[客戶端驗收](../docs/client-ports.md)或[外掛盤點](../docs/agent-plugin-audit.md)。未驗證的操作記為缺口。先寫能重現差異的測試，再修補實作。
3. 套件測試放在 `packages/<package>/tests/`，Web 測試放在 `apps/chat-ui/src/`。使用可直接執行的 `it("[instructions.scoped] …", …)` 或 `test`，檔名以 `.test.ts` 結尾。ID 使用小寫英文、數字與點。瀏覽器流程另登記在 [port-coverage.ts](../apps/chat-ui/scripts/port-coverage.ts)，在 [staged.mts](../scripts/staged.mts) 補齊受影響的路徑。
4. 保留來源名稱、能力 ID、關聯測試 ID 和缺口 ID。更換測試檔或描述時沿用 ID。補齊後在原缺口加上 `closed_by`，指向同一零件內有測試的能力 ID，留下原始差異和驗收條件。
5. 暫存新檔後執行 `npm run ports:check -- --list`。這會列出本地測試檔和仍開放的缺口。用 `npm run precommit` 跑實際測試，報告通過範圍及尚未驗證的環境。

以 [AGENTS.md 載入器](../packages/server/src/instructions.ts) 為例，根目錄與巢狀指示的順序，以及指向工作樹外的連結，由[兩個案例](../packages/server/tests/instructions.test.ts)分別驗證。

```yaml
- name: agents-md
  repository: https://github.com/agentsmd/agents.md
  revision: d001185d792eb6402a58e4cbef1c228b309ec25d
  license: MIT
  source_policy: public-reference-only-no-copy
  extraction_scope: [巢狀專案指示]
  current_adaptation: [AGENTS.md, packages/server/src/instructions.ts]
  contract:
    input: 工作樹與操作相對路徑
    output: 依目錄層級排列的指示及來源
    roles: 專案維護者、載入器與 agent
    permissions: 只讀取工作樹內指示，文字不能擴權
  capabilities:
    instructions.hierarchy:
      upstream: 依作用域繼承專案指示
      retained: 先取根目錄再載入沿途說明，略過越界連結
      tests: [instructions.scoped, instructions.boundary]
  gaps:
    instructions.conflicts:
      difference: 保留原文，未自動裁定衝突
      acceptance: 改動合併策略前驗證父子規則衝突時的來源順序與權限
```

### 本機檢查的範圍

- `npm run ports:check` 離線檢查欄位、來源版本、UI 歸屬文件、Orca 手機程式檔與逐檔來源表、已登記的套件鎖定版本、本地路徑、測試 ID 及瀏覽器清單。與本機 `HEAD` 比對，防止同一提交刪除能力與測試。新增測試檔要先納入 Git。
- 一般程式改動跑 smoke、受影響套件與瀏覽器流程。清單、移植檢查器或發版說明變動會選取所有登記案例，執行結果須逐一通過。一般文件沿用輕量檢查。
- 工具無法辨認未申報的來源、核定授權適用性、判斷斷言是否足夠或發現上游新功能。審查者仍需核對原始版本、檔案差異和實際結果。外部評測紀錄只描述參考範圍，本機重播不代表取得認證。

## Reference-only rules

1. Record the public repository, relevant commit or release, and observed
   concept when researching a project. Add a complete entry to `upstreams.yaml` when adopting a workflow.
2. Implement the idea independently from this repository's own protocol,
   architecture, and tests.
3. Never copy upstream prompt text, source files, patches, generated output, or
   proprietary behavior.
4. Never represent compatibility with a project as redistributed source or
   upstream endorsement.
5. Use public documentation and publicly accessible repository behavior only.
6. Review Apache-2.0 obligations for this project and preserve third-party
   licenses for normal dependency packages.

## Current strategy

- Pi: independently implement the bounded microkernel loop.
- OpenCode/Codex: independently implement exploration and patch-first worktree
  behavior.
- Cline: independently implement Plan/Act, checkpoints, approvals, and Memory
  Bank semantics.
- Claude Code: use only public workflow concepts; no proprietary source claim.
- OpenClaw: independently implement event persistence, leases, and continuous
  recovery.
- [Google Research Harness²](https://github.com/google-research/harness2):
  [independent ACT implementation](../docs/harness2.md) with paired task
  executions, composition and retained evidence. MetaHarness still handles
  manifest proposals and shadow replay separately.
- FrontierHarness Eval (`https://github.com/frontier-harness-eval/eval`):
  recorded as an external certification benchmark suite to evaluate Scrapyard
  Harness end-to-end without vendoring benchmark tasks or upstream source.

Use a normal package dependency or a separately reviewed Apache-compatible
module for any future source distribution. Document its scope before integration.

Vibe Kanban informs task boards and checkpoint review. The VS Code approval
indicator uses Orca as an interaction reference. Source reuse is limited to
the mobile UI scope described above.

純研究論文可用 `arXiv:編號v版本` 搭配完全相同的版本網址，僅限 reference-only。原始碼來源仍須固定 40 位 commit。
