# Scrapyard 目前開發狀態

<!-- scrapyard:release -->

[Harness Server / Client v0.42.1](https://github.com/u9401066/scrapyard-harness/releases/tag/v0.42.1) · Web v0.39.1 · [VSIX v0.17.1](https://github.com/u9401066/scrapyard-harness/releases/download/v0.42.1/scrapyard-vscode-client-0.17.1.vsix)

<!-- /scrapyard:release -->

## 已可使用

- 在 HF Chat UI 的同一個對話旁檢查流程、看板和變更。用 Ctrl / ⌘ + K 搜尋節點、執行紀錄和工作區設定。手機用底列進入流程。
- 指引依計畫版本、節點、角色與派工次數交付。重用流程從同專案的目前版本建立新工作樹，複製原計畫和相依，重新進入 PLAN。舊的授權、檔案變更、指引與暫緩都留在來源對話。
- Web「安裝與連線」顯示發版組合。檢查實際部署和已裝 VSIX 時使用 [發版程序](../../CONTRIBUTING.md#開發告一段落就發版)，區分網站、發行檔和編輯器內的版本。

## 待驗證與候選工作

- 跨專案流程模板、統一待辦收件匣及可自訂快捷鍵仍未完成。先檢查[既有能力與缺口](../../references/upstreams.yaml)再決定優先順序。
- 同一頁跨面板會保留節點草稿，切換對話或重載前要先送出。驗證跨工作階段的持久化時，分開檢查節點指引和對話草稿。
- [系統原則](systemPatterns.md)與 [MEM 交接](../../memory-bank/activeContext.md)只記錄可重現的專案狀態。主機、裝置、部署證據與未公開資料留在本機。
