# Contributing

This project is Apache-2.0 licensed.

## 開發與提交

本專案參考 [NSForge 的開發與提交原則](https://github.com/u9401066/nsforge-mcp/blob/06562e359311a7289621801ca00989463f42621f/AGENTS.md)，配合 TypeScript 工作區調整。

- 早期開發直接替換過時介面，同步更新呼叫端、契約、測例與說明。保留已凍結的事件、記錄、來源與版本。
- 首次執行 `npm ci` 和 `git config core.hooksPath .githooks`。升級前對照穩定版與共用鎖檔，避免跳過解析或強制安裝不相容版本。
- 用 `npm run smoke` 快速驗證核心流程，無須暫存。測試用本機暫存庫和 SQLite，涵蓋工具權限、Plan/Act、checkpoint 還原、重啟恢復、WebSocket、IDE 與瀏覽器配對。無須外部模型。
- 暫存要提交的檔案後用 `git hook run pre-commit` 或直接 `git commit`。兩者都執行 `npm run precommit`。程式變更跑 smoke、增量編譯與受影響的測例。一般說明文件只檢查暫存差異與格式。同一檔案的暫存內容和工作目錄若有差異，先整理要提交的內容。修好失敗案例再提交，報告只涵蓋實測範圍。
- 平常省略全庫檢查、效能基準與 pre-push 重測。資料遷移、權限邊界、破壞性協定改動或大規模相依升級等重要變更，才由維護者手動啟動 [完整 CI](.github/workflows/ci.yml)。一般 push、PR、tag 和發版都不會觸發。
- 修改移植功能時，更新[操作對照表](docs/client-ports.md)、對應測試、`apps/chat-ui/scripts/port-coverage.ts` 和 `scripts/staged.mts`。瀏覽器首次安裝使用 `npx playwright install chromium`。

## 開發告一段落就發版

一組可用功能完成時升次版，修正完成時升修訂版。同批功能與修正合併發一次。開發中間的提交與單純文件修改沿用原版號。由負責該階段的開發者或 agent 在本機收尾，不設排程，也不等待 CI。

1. 確認 `main` 已包含預計發出的變更。功能版使用 `npm run release:prepare -- minor "功能摘要"`，修正版使用 `npm run release:prepare -- patch "修正摘要"`。命令在本機更新核心套件、內部相依、鎖檔、兩份 manifest、協定版本與版本說明。Web、VSIX 與外掛各自維護版號。
2. 補齊 `releases/vX.Y.Z.md` 的使用者可見變更、驗證範圍與已知限制。核對差異並暫存。發版說明會讓 pre-commit 加跑跨端工作區、外掛與全部登記的 Chromium 流程。提交成功後確認工作目錄沒有其他已追蹤變更。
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
