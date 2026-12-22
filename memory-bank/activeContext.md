# 交接重點

<!-- scrapyard:release -->

[Harness Server / Client v0.61.1](https://github.com/u9401066/scrapyard-harness/releases/tag/v0.61.1) · Web v0.58.1 · [VSIX v0.36.1](https://github.com/u9401066/scrapyard-harness/releases/download/v0.61.1/scrapyard-vscode-client-0.36.1.vsix)

<!-- /scrapyard:release -->

**v0.61.1 · [候選修改審查](../docs/failure-evidence.md)**　單檔檢查點可直接送審，明確要求補查才恢復原有工具。未核准不交付。已用合成題與真實模型對照，正式模型路由維持原設定。尚無大型專案或其他模型的泛化證據。

**v0.61.0 · [Orca Web 工作台](../docs/orca.md)**　在 Web 以同源外部模組組合導覽，Desktop 仍用 ACP adapter v0.2.0。只啟用通過摘要核對的模組。原對話不重掛，瀏覽器無一般終端權限。已測兩個已配對的 Chromium 設定檔，另以 [Luna low 實測三輪](../docs/orca-luna.md)，後兩輪逐檔核對通過。未測實體手機或正式模型服務。

**v0.60.0 · [Orca 原生對話](../docs/orca.md)**　原生對話與唯讀面板採分開授權。Luna low 合成題第三輪 6/6，兩次先前失敗保留。尚未測正式模型或跨裝置交接。

**v0.59.0 · [Orca 桌面唯讀面板](../docs/orca.md)**　在 Orca 查看未封存專案的進度與待核准數，點任務回到原對話。配對 24 小時有效，執行與核准留在 Harness。

**v0.58.0 · [計畫版本、復原與用量實測](../docs/self-improvement-0.58.md)**　核准或退回只作用於所見版本。修復千筆事件後恢復舊補丁、寫入後檢查點失敗與模型耗用漏記。調整外掛的驗收文字判斷，超長等待及無法序列化的內容採保守處理。

**v0.57.0 · [依角色與任務組裝 Agent，核對外掛啟動條件](../docs/plugin-activation.md)**　在工作區的 Agent 配方依角色和任務限制外掛，或在除錯時加入角色可用的本機唯讀歷史與搜尋。組裝圖分開顯示預覽、最近送模的工具與實際呼叫結果。Web、VS Code 共用配方差異。技能探索延後讀取正文，聊天、規劃和執行尊重供應者限流等待。

**v0.56.0 · [先聊天，再把原對話轉為專案](../docs/chat-to-project.md)**　一般對話完成一輪問答後，按「轉為專案」加入現有專案、用既有儲存庫成立專案，或在 Harness 主機建立新 Git 儲存庫。可從對話挑選內容，核對工作目標與驗收條件。原對話 ID、歷史和草稿保留。VS Code 的「轉為專案」命令會開啟同一段對話的 Web 確認畫面。

**v0.55.1 · [修復小螢幕核准時需求被捲走](../docs/workspace-desk.md)**　手機審閱使用實測輸入區高度。320 × 680 的單步範例可同時看到完整需求與核准操作。

**v0.55.0 · [手機審閱計畫與跨裝置交接](../docs/workspace-desk.md)**　手機同屏審閱需求與核准，流程與驗證之間可保留草稿。Web 和 VS Code 使用同一套對話標題。

**v0.54.0 · [搜尋工具所屬的外掛與角色](../docs/workspace-desk.md)**　同一份已授權目錄支援五類能力搜尋，設定依組裝、權限與偏好分組。

**v0.53.0 · [在工作詳情核對流程與驗證紀錄](../docs/workspace-desk.md)**　將四種工作檢視集中到一個面板，核對預期條件與已執行的基準檢查。

**v0.52.0 · [在需求旁審閱計畫](../docs/workspace-desk.md)**　計畫核准回到對話內，保留真實訊息、分支操作和個別工具授權。

**v0.51.0 · [分開收件匣、專案與儲存庫](../docs/workspace-desk.md)**　側欄直達跨庫專案與收件匣，來源管理另有入口。

**v0.50.0 · [專案工作總覽與交付追蹤](../docs/project-model.md)**　從任務中心搜尋跨庫工作、查看交付進度，直接前往對話、流程與變更。GitHub App 連結、Agent 配方和環境驗證集中在同一項工作。

**v0.49.0 · [讓工作選擇 Agent 配方與執行策略](../docs/project-model.md)**　每庫可在計畫核准前預覽配方、角色工具數與主機路由，選擇執行和驗證方式。

**v0.48.0 · [GitHub App 工作連結](../docs/project-model.md)**　在 GitHub 安裝後，已配對瀏覽器可連結 GitHub App，預覽指定 Issue 或 PR，確認後將連結與狀態附在工作項目。

**v0.47.0 · [跨庫交付與整體驗收](../docs/project-model.md)**　可指定先交付的儲存庫。其餘庫在收到人工確認的摘要後各自規劃，最後按版本整體驗收。

**v0.46.0 · [多庫工作範圍與本機比對](../docs/project-model.md)**　每庫可選擇僅供比對，並在 VS Code 直接對照本機檔案和 checkpoint。

**v0.45.0 · [可重建的驗證環境](../docs/project-model.md)**　工作項目可按儲存庫保存多版驗證設定與結果。已用內建範例在兩個全新斷網容器實測兩種流程。

**v0.44.0 · [專案與工作項目](../docs/project-model.md)**　從任務中心開啟「專案工作」，保存跨儲存庫的共同目標與驗收。工作階段保留各自的對話與核准，IDE 可見專案名和工作編號。

**v0.43.1 · [複製與派工核准](../docs/workspace-desk.md)**　看板複製工作樹後，副本需重新核准。任務中心依相依與暫緩顯示可執行步驟。新建的溫度練習含建置檢查。

優先確認用戶端與伺服器使用同一次發行的成品。「安裝與連線」列出建置組合，實際安裝則在對應 extension host 核對。多人或遠端工作區應區分本機與遠端的安裝位置。

[目前功能與限制](../.scrapyard/memory/activeContext.md) · [進度](progress.md) · [決策](decisionLog.md) · [發版程序](../CONTRIBUTING.md#開發告一段落就發版)
