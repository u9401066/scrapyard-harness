# Scrapyard 目前開發狀態

<!-- scrapyard:release -->

[Harness Server / Client v0.55.1](https://github.com/u9401066/scrapyard-harness/releases/tag/v0.55.1) · Web v0.52.1 · [VSIX v0.30.1](https://github.com/u9401066/scrapyard-harness/releases/download/v0.55.1/scrapyard-vscode-client-0.30.1.vsix)

<!-- /scrapyard:release -->

**v0.55.1 · [修復小螢幕核准時需求被捲走](../../docs/workspace-desk.md)**　手機審閱使用實測輸入區高度。320 × 680 的單步範例可同時看到完整需求與核准操作。

**v0.55.0 · [手機審閱計畫與跨裝置交接](../../docs/workspace-desk.md)**　手機同屏審閱需求與核准，流程與驗證之間可保留草稿。Web 和 VS Code 使用同一套對話標題。

**v0.54.0 · [搜尋工具所屬的外掛與角色](../../docs/workspace-desk.md)**　同一份已授權目錄支援五類能力搜尋，設定依組裝、權限與偏好分組。

**v0.53.0 · [在工作詳情核對流程與驗證紀錄](../../docs/workspace-desk.md)**　將四種工作檢視集中到一個面板，核對預期條件與已執行的基準檢查。

**v0.52.0 · [在需求旁審閱計畫](../../docs/workspace-desk.md)**　計畫核准回到對話內，保留真實訊息、分支操作和個別工具授權。

**v0.51.0 · [分開收件匣、專案與儲存庫](../../docs/workspace-desk.md)**　側欄直達跨庫專案與收件匣，來源管理另有入口。

**v0.50.0 · [專案工作總覽與交付追蹤](../../docs/project-model.md)**　從任務中心搜尋跨庫工作、查看交付進度，直接前往對話、流程與變更。GitHub App 連結、Agent 配方和環境驗證集中在同一項工作。

**v0.49.0 · [讓工作選擇 Agent 配方與執行策略](../../docs/project-model.md)**　每庫可在計畫核准前預覽配方、角色工具數與主機路由，選擇執行和驗證方式。

**v0.48.0 · [GitHub App 工作連結](../../docs/project-model.md)**　在 GitHub 安裝後，已配對瀏覽器可連結 GitHub App，預覽指定 Issue 或 PR，確認後將連結與狀態附在工作項目。

**v0.47.0 · [跨庫交付與整體驗收](../../docs/project-model.md)**　可指定先交付的儲存庫。其餘庫在收到人工確認的摘要後各自規劃，最後按版本整體驗收。

**v0.46.0 · [多庫工作範圍與本機比對](../../docs/project-model.md)**　每庫可選擇僅供比對，並在 VS Code 直接對照本機檔案和 checkpoint。

**v0.45.0 · [可重建的驗證環境](../../docs/project-model.md)**　工作項目可按儲存庫保存多版驗證設定與結果。已用內建範例在兩個全新斷網容器實測兩種流程。

**v0.44.0 · [專案與工作項目](../../docs/project-model.md)**　從任務中心開啟「專案工作」，保存跨儲存庫的共同目標與驗收。工作階段保留各自的對話與核准，IDE 可見專案名和工作編號。

**v0.43.1 · [複製與派工核准](../../docs/workspace-desk.md)**　看板複製工作樹後，副本需重新核准。任務中心依相依與暫緩顯示可執行步驟。新建的溫度練習含建置檢查。

## 已可使用

- [專案來源](../../docs/project-sources.md)可建測試 Git 專案、選擇資料夾檔案、複製 GitHub 預設分支，或將 HEAD／ACT checkpoint 匯出為新的私人或公開個人儲存庫。主機帳號的讀取和發布需要分開的 IDE 核准。

- 在 HF Chat UI 的同一個對話旁檢查流程、看板和變更。用 Ctrl / ⌘ + K 搜尋節點、執行紀錄和工作區設定。手機用底列進入流程。
- 指引依計畫版本、節點、角色與派工次數交付。重用流程從同專案的目前版本建立新工作樹，複製原計畫和相依，重新進入 PLAN。舊的授權、檔案變更、指引與暫緩都留在來源對話。
- Web「安裝與連線」顯示發版組合。檢查實際部署和已裝 VSIX 時使用 [發版程序](../../CONTRIBUTING.md#開發告一段落就發版)，區分網站、發行檔和編輯器內的版本。

## 待驗證與候選工作

- 真實帳號讀取和公開 clone 已在隔離環境驗證。建庫使用替身、推送至本機 Git，未替使用者建立 GitHub 測試庫。個人 OAuth、組織建庫和瀏覽器雙向同步尚待規劃。

- 跨專案流程模板、統一待辦收件匣及可自訂快捷鍵仍未完成。先檢查[既有能力與缺口](../../references/upstreams.yaml)再決定優先順序。
- 同一頁跨面板會保留節點草稿，切換對話或重載前要先送出。驗證跨工作階段的持久化時，分開檢查節點指引和對話草稿。
- [系統原則](systemPatterns.md)與 [MEM 交接](../../memory-bank/activeContext.md)只記錄可重現的專案狀態。主機、裝置、部署證據與未公開資料留在本機。
