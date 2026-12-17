# Contributing

This project is Apache-2.0 licensed.

## 開發與提交

本專案參考 [NSForge 的開發與提交原則](https://github.com/u9401066/nsforge-mcp/blob/06562e359311a7289621801ca00989463f42621f/AGENTS.md)，配合 TypeScript 工作區調整。

- 早期開發直接替換過時介面，同步更新呼叫端、契約、測例與說明。保留已凍結的事件、記錄、來源與版本。
- 首次執行 `npm ci` 和 `git config core.hooksPath .githooks`。升級前對照穩定版與共用鎖檔，避免跳過解析或強制安裝不相容版本。
- 用 `npm run smoke` 快速驗證核心流程，無須暫存。測試用本機暫存庫和 SQLite，涵蓋工具權限、Plan/Act、checkpoint 還原、重啟恢復、WebSocket、IDE 與瀏覽器配對。無須外部模型。
- 暫存要提交的檔案後用 `git hook run pre-commit` 或直接 `git commit`。兩者都執行 `npm run precommit`。程式變更跑 smoke、增量編譯與受影響的測例。一般說明文件只檢查暫存差異與格式。同一檔案的暫存內容和工作目錄若有差異，先整理要提交的內容。修好失敗案例再提交，報告只涵蓋實測範圍。
- 平常省略全庫檢查、效能基準與 pre-push 重測。資料遷移、權限邊界、破壞性協定改動或大規模相依升級等重要變更，才由維護者手動啟動 [完整 CI](.github/workflows/ci.yml)。一般 push、PR、tag 和發版都不會觸發。

## 讓失敗留下可重現的證據

**Scrapyard 可以容許開發中的失敗，但每一次失敗都應該留下足以避免下次重犯的證據。**

1. 記下版本、最小觸發條件、預期和實際結果。重試成功後保留最初的失敗。偶發問題先記錄重現次數、限制與待驗證的假設。
2. 本機檢查若失敗，查看終端與 `data/failures/` 的重跑資訊。任務中途失敗可按 run ID 對照 `KERNEL_FAILURE` 與後續結果。指紋只能比對紀錄，無法還原原始內容。
3. 把可重現的問題縮成合成案例，先確認舊行為失敗，再提交修補和離線回歸測試。公開紀錄只保留必要的測試資料和統計，避免原始輸入、內網位址和機密。
4. 變更 agent 核心時，分別評估正確性、完成率、權限邊界和成本。以 `npm run eval:score` 離線核對[真實模型對照及反例](docs/failure-evidence.md)。一般 hook 不連模型。

## 每次移植都保留五項紀錄

1. 對照上游固定版本，按[登記說明](references/README.md)在 [upstreams.yaml](references/upstreams.yaml) 一起寫下來源、契約、能力清單、缺口清單與回歸測試。直接移植、使用 SDK、獨立實作和外部評測參考要分清楚。
2. 上游升版時，逐項比對可完成的操作、拒絕路徑與失敗恢復。修補缺口先重現問題，再改實作。保留原有 ID，新增測試並用 `closed_by` 連到本地已驗證的能力。
3. 修改客戶端時，同步[操作對照表](docs/client-ports.md)、`apps/chat-ui/scripts/port-coverage.ts` 和 `scripts/staged.mts`。瀏覽器首次安裝使用 `npx playwright install chromium`。
4. 暫存實作、測試及清單後，執行 `npm run ports:check -- --list` 核對內容，再跑 `npm run precommit`。日常只跑 smoke 和受影響案例。更新來源清單或發版時，所有登記案例均須實際通過。

## 開發告一段落就發版

一組可用功能完成時升次版，修正完成時升修訂版。同批功能與修正合併發一次。開發中間的提交與單純文件修改沿用原版號。由負責該階段的開發者或 agent 在本機收尾，不設排程，也不等待 CI。

1. 確認 `main` 已包含預計發出的變更。功能版使用 `npm run release:prepare -- minor "功能摘要"`，修正版使用 `npm run release:prepare -- patch "修正摘要"`。命令在本機更新核心套件、內部相依、鎖檔、兩份 manifest、協定版本與版本說明。Web、VSIX 與外掛各自維護版號。
2. 補齊 `releases/vX.Y.Z.md` 的使用者可見變更、驗證範圍與已知限制。核對差異並暫存。發版說明會讓 pre-commit 加跑跨端工作區、外掛與全部登記的移植回歸測試，包含 Web 和 IDE 的 Chromium 流程。提交成功後確認工作目錄沒有其他已追蹤變更。
3. 核對本機和遠端版本，確認 tag 與 Release 尚未使用。以已通過 hook 的 commit 建立附註 tag，將 main 與 tag 一起推送，再由本機 [GitHub CLI](https://cli.github.com/manual/gh_release_create) 發布。

```sh
set -eu
test "$(git branch --show-current)" = main
git diff --quiet
git diff --cached --quiet
tag="v$(node -p 'require("./package.json").version')"
sha="$(git rev-parse HEAD)"
git show "$sha:releases/$tag.md"
git tag -a "$tag" "$sha" -m "Scrapyard Harness $tag"
git push --atomic origin "$sha:refs/heads/main" "refs/tags/$tag"
remote="$(git ls-remote origin "refs/tags/$tag^{}")"
test "${remote%%[[:space:]]*}" = "$sha"
gh release create "$tag" --verify-tag --title "Scrapyard Harness $tag" --notes-file "releases/$tag.md"
```

若推送或發布中斷，先核對遠端 main、tag 解參照後的 SHA 和 Release 狀態。只有 tag 指向預期 SHA 且尚未發布時才補發。遇到衝突停止查明原因，保留既有 tag 與發版紀錄。

## Source-origin rule

Do not copy upstream agent code, prompts, patches, or generated output into this
repository. Public repositories may be studied for concepts and observable
interfaces, then reimplemented independently in this TypeScript workspace.
Record references under `references/`.

One exception is Hugging Face Chat UI in `apps/chat-ui`. Maintain it in
this repository, preserve its Apache-2.0 LICENSE and attribution, identify
modified files, and update the recorded revision on upstream imports.
Use the root npm workspace and shared client exports. The second exception
covers selected MIT-licensed Orca mobile components and their supporting
utilities in `apps/chat-ui/src/lib/orca-mobile`. Preserve the license, credit
Lovecast, document source paths and revisions, and test mobile interactions.
Other Orca subsystems and Vibe Kanban remain workflow references.
