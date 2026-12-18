# Scrapyard Web 功能盤點

**盤點基準為 Harness v0.18.0、Web 0.24.0 與 Hugging Face Chat UI [4c3e8db](https://github.com/huggingface/chat-ui/tree/4c3e8dbcc6af77dea2f6703c0140349f194f4e61)。** 先讓使用者能回答「這次由誰執行、能用哪些工具、為什麼被擋、我的選擇會影響哪個專案」，再逐項恢復聊天操作。

這份清單查核原始碼、呼叫路徑和既有測試。下表保留當時的缺口，供後續版本逐條對照。[客戶端驗收](client-ports.md)與[來源清單](../references/upstreams.yaml)記錄實際釋出的能力和測試。v0.18.0 有 25 個受保護的 Web 流程，包含 Scrapyard 自建功能，這個數字不能換算成 HF 功能覆蓋率。

## v0.35.0 從查看外掛到套用配方

Web 0.36.0 可以從組裝圖進入 Agent 配方，選取可調外掛、閱讀策略和編輯格式，按角色對照工具增減，儲存後在同專案另一個對話確認套用。VS Code 0.15.0 共用差異預覽與確認。窄螢幕仍有九個設定分頁，分支切換和引用回查還需要整合進逐字稿。[圖解與下一輪的驗收方式](agent-builder.md)

## v0.22.0 推進聊天 5

Web 0.28.0 可選取、拖放、貼上、預覽和移除附件。伺服器接收文字和符合模型能力的圖片。跨裝置草稿採用手動儲存與版本檢查，附件不會隨草稿上傳。[裝置權限、大小與保存範圍](client-ports.md#附件與跨裝置草稿)列出限制。上游圖表、引用及重新下載附件仍是缺口。

## v0.21.0 完成聊天 4

Web 0.27.0 的訊息操作列可以重寫提問、重新生成或從某一則訊息建立一般聊天分支。分支可回到原始對話。未建立完整分支樹。[驗收與限制](client-ports.md#訊息分支)。

## v0.20.0 完成聊天 2

Web 0.26.0 與 VS Code 0.14.0 支援更名、封存和還原。名稱留空即可恢復自動標題。封存不取消任務，不會刪除工作樹、事件或待核准項目。詳見[跨端操作與驗收](client-ports.md#整理對話)。

## v0.19.0 實作進度

[工作區設定圖文操作](workspace-settings.md)涵蓋這一版新增的六個分頁和輸入區側問。表中的編號對應下方 v0.18.0 的原始盤點，保留每個缺口與驗收方式。

| 編號       | 本版驗收結果                                                                     | 後續                                                                 |
| ---------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| P0-1、P0-2 | 可看外掛、角色權限與選中工具，依來源確認並加入技能。同一技能仍待套用時不重複加入 | 顯示已消費技能的執行回合與結果                                       |
| P0-3、P1-2 | 依對話切換選用工具及 MCP，連線須另確認。重啟後保留，主排程與驗證員都套用限制     | 全域設定需另分管理權，加入並行修改的版本衝突提示、稽核與回復         |
| P0-4、P0-5 | 可看 Hook 階段與比對規則、角色模型和預設路由。實際派工紀錄仍在看板               | 並排顯示最近一次執行、失敗檢查與對應設定。尚不能改寫 Hook 或改派模型 |
| P1-1       | TOON 與 LSP 可在外掛清單查閱套件資訊                                             | 補上 Prompt 來源、LSP 健康狀態與實際編碼選擇                         |
| 聊天 1、3  | Web 與 VS Code 共用獨立側問，外觀與字級可在瀏覽器保存                            | Web 新側問從最近的有效訊息開始，仍缺選取任意片段及模型切換           |

**下一批建議先做聊天 6 和 7。** 逐項編輯或取消佇列時，先驗證背景取件不能重複執行。串流需驗證中斷後能依回合補齊進度、只顯示一次最終回答。下方保留 v0.18.0 盤點原貌，實際進度見上方各版紀錄。

## 為什麼原始碼有，畫面卻沒有

1. [Vite 設定](../apps/chat-ui/vite.config.ts)使用 `src/scrapyard/routes`，並在建置時關閉 ML Assistant。首頁和合法的 `/conversation/[id]` 會導向 `/workspaces`，由 [ScrapyardWorkspace](../apps/chat-ui/src/lib/components/ScrapyardWorkspace.svelte) 傳入 `workspace`、單一合成模型與文字訊息。
2. [NavMenu](../apps/chat-ui/src/lib/components/NavMenu.svelte) 的工作區分支隱藏原版 Models、MCP Servers 與 Settings，對話項目設為唯讀。[ChatWindow](../apps/chat-ui/src/lib/components/chat/ChatWindow.svelte) 在工作區清空附件類型，送出時先呼叫 Harness。原有的 [ChatInput](../apps/chat-ui/src/lib/components/chat/ChatInput.svelte) 又把 MCP 選單放在附件工具區裡。只恢復按鈕仍接不到正確的服務。
3. 工作區請求須同時通過 [SvelteKit 代理](../apps/chat-ui/src/scrapyard/routes/workspaces/api/%5B...resource%5D/+server.ts)與 [Harness 裝置授權](../packages/server/src/http/web-access.ts)。後端已有的管理員 API、IDE WebSocket 方法不會自動出現在 Web。上游的 MongoDB、帳號與推論服務不在[匯入範圍](../apps/chat-ui/NOTICE.scrapyard)。
4. [聊天閘道](../packages/server/src/http/openai-gateway.ts) 對一般對話直接呼叫聊天模型。綁定專案後才解析 Harness 指令。因此某些功能可用指令完成，卻缺少可探索的操作頁。

## 已可用，補功能時必須保留

| 工作流程       | Web 入口與限制                                                                                                | 現有回歸 ID 舉例                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 配對與重新連線 | 配對頁可下載 VSIX、開啟編輯器、前往原始碼。選單可撤銷此瀏覽器                                                 | `connect.web`、`web.pairing`                                                |
| 對話與程式碼   | 新對話、按標題或 repo 搜尋、篩選待核准項目、Markdown 與程式碼摺疊。文字草稿只留在目前掛載的工作區，最多 20 筆 | `catalog.pending`、`chat.live`、`chat.code`、`chat.drafts`、`chat.delivery` |
| 專案與任務     | 輸入區加入專案、專案管理、固定多庫版本、隔離驗證、跨庫任務中心                                                | `projects.manage`、`environment.verify`、`hub.web`、`hub.group`             |
| 執行與審查     | 對話內核准、看板重試、按需開啟診斷、checkpoint 差異和逐行評論                                                 | `board.retry`、`chat.diagnostics`、`review.ranges`、`review.batch`          |
| 手機 Web       | 底部分頁、更多操作、鍵盤避讓、搜尋差異檔案                                                                    | `mobile.shortcuts`、`mobile.keyboard`、`mobile.files`                       |

## 第一批，補齊 Harness 管理入口

以下依一般配對使用者可執行的操作拆分。P0 先補查詢與範圍明確的動作。P1 涉及持久化或變更授權，須另驗證。安全檢查不能靠前端藏按鈕。

| 順序                     | v0.18.0 已有的路徑與缺口                                                                                                                                                                   | 怎樣驗收                                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P0-1 外掛與角色          | [外掛檢查](../packages/server/src/plugins/capabilities.ts) 和 IDE 的 `plugins.inspect` 可預覽工具。看板只有已執行的角色紀錄                                                                | 不綁 repo 也能查看已安裝版本、宣告和註冊差異。輸入模擬任務後區分角色可用、選中、被擋及原因。預覽不派工、不呼叫模型、不建立 MCP 連線                                      |
| P0-2 Skills              | 專案對話能輸入 `/skills`、`/skill 名稱`。[SkillRuntime](../packages/server/src/skills/runtime.ts) 同名時優先使用專案版本。獨立的 `/v1/skills/activate` 只回傳內容                          | 顯示名稱、簡介和實際來源。選定技能後核對作用中的對話和來源，確認才讀取正文並交給該工作階段。取消、切庫或失效不送出，重試不重複注入                                       |
| P0-3 MCP                 | [McpHub](../packages/server/src/mcp/hub.ts) 支援列名、連線、列工具及呼叫。讀取完整工具目錄可能啟動程序或連網。上游管理器使用另一套瀏覽器儲存與 OAuth                                       | 分開顯示已宣告、未探測、已連線和失敗。列名不啟動服務，探測須說明影響範圍並獲准。被禁止的工具在搜尋和執行都不可用，局部失敗仍能檢視其他服務                               |
| P0-4 Hooks               | [HookRunner](../packages/server/src/hooks.ts) 讀工作樹的 `scrapyard.manifest.yaml`，處理工具前、工具後與停止階段。診斷僅列事件類別、時間和來源等摘要                                       | 標示內建檢查與專案規則、階段、符合的工具。空白設定、格式錯誤及執行失敗要能區分。不下發命令、輸出原文或提供跳過 hygiene 的開關                                            |
| P0-5 模型與路由          | [模型路由器](../packages/server/src/model/router.ts) 會依角色選擇模型。Web 的 `/v1/models` 在 [HTTP 服務](../packages/server/src/http/app.ts) 回傳 repo 別名。看板只能回看執行時的 modelId | 分別列出角色設定、套用的預設模型、上次執行使用的模型和執行模式。使用授權的模型別名，隱藏服務網址與密鑰。不可用 repo 下拉選單模擬切換模型                                 |
| P1-1 Prompt、LSP 與 TOON | [目錄 API](../packages/server/src/http/app.ts) 和 [TOON 編碼器](../packages/server/src/plugins/agent-messages.ts) 已存在，Web 缺少來源和狀態說明                                           | 能辨識模板來源、LSP 提供者和訊息格式，不顯示私有提示正文。缺少提供者與無法連線分開標示，查看狀態不執行工具                                                               |
| P1-2 實際變更設定        | [服務組裝](../packages/server/src/services.ts) 在初始化時載入外掛、角色、MCP 和工具。裝置配對本身沒有分配管理員或跨團隊權限                                                                | 每項操作明列只影響本對話、專案或伺服器、何時生效和如何撤銷。測試過期版本衝突、拒絕、重啟、執行中的任務及另一對話的隔離。全域安裝、改命令和憑證設定保留給明確授權的管理者 |

直接將 `/v1/plugins` 或 `/v1/skills` 整包轉送會帶出 `root` 或 `location`。管理畫面應只接收必要欄位。能力預覽也不等於獲得實際執行權限。先沿用 [角色與權限測試](../packages/server/tests/plugin-capabilities.test.ts) 的 `plugins.scope`、`plugins.audit`、`plugins.verify`、`mcp.filtered`，再加上 Web 操作、裝置撤銷與跨來源拒絕案例。

## 第二批，逐一恢復聊天操作

每一列都可獨立排入版本。上游有些功能只在 HuggingChat、指定模型或 ML Assistant 模式啟用，移植前應先確認 Harness 的使用情境。

| 順序                 | 上游對照與本地落差                                                                                                                                                                                                                                                                                                                                                                                                | 最小驗收                                                                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 側邊提問           | [HF SideQuestionPanel](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/lib/components/chat/SideQuestionPanel.svelte) 需符合模式條件。現有 Web 送出會跳過攔截，`/btw` 可能進入主規劃或後續指示。[IDE RPC](../packages/server/src/http/rpc.ts) 已有 `session.sideChat.ask/get`                                                                                             | 使用[既有側聊](../packages/server/src/http/side-chat.ts)綁定可見訊息，支援追問與重開。執行中也能問，切換對話不貼錯，主事件流與草稿不變。無法使用時要提示並保留輸入 |
| 2 對話整理           | [HF 對話選單](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/lib/components/NavConversationItem.svelte) 有更名和刪除。本地清單唯讀，[標題取自第一則使用者訊息](../packages/server/src/store/event-store.ts)                                                                                                                                                             | 先做更名、封存和還原。Web 與 IDE 重開後一致，封存不刪事件、工作樹或執行中任務。若另做永久刪除，先定義資料保留和權限                                                |
| 3 設定與模型         | [HF 導覽](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/lib/components/NavMenu.svelte) 通往設定與[模型清單](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/routes/models/+page.svelte)。本地有明暗主題與看板思考強度，其他偏好多為[初始化值](../apps/chat-ui/src/scrapyard/routes/+layout.svelte)                            | 把瀏覽器偏好、會話控制和伺服器模型分層。重新整理後保留偏好。模型選擇限於伺服器允許的項目，下一輪請求與執行紀錄可驗證結果                                           |
| 4 編輯與重試         | [HF 訊息操作](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/lib/components/chat/ChatMessage.svelte) 有編輯與重送。本地訊息唯讀，送出失敗重試、看板重試和整個會話分支各有不同語意                                                                                                                                                                                       | 取回文字至草稿或從指定回合建立分支，明確送出才新增事件。不修改舊回合，不自動重播工具、核准或寫入                                                                   |
| 5 附件與草稿         | [HF 草稿](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/lib/stores/composerDrafts.ts) 還含檔案、圖表和引用。[本地草稿](../apps/chat-ui/src/lib/stores/composerDrafts.ts) 保存文字及重試 ID，`/chat` 只送文字和訊息 ID                                                                                                                                                  | 先做文字檔，後做圖片。逐檔限制類型、大小、會話讀取和生命週期。驗證切換、刪除、失敗重試、裝置撤銷、模型不支援時的提示。URL 抓取需獨立網路授權                       |
| 6 逐項佇列           | [HF 排隊輸入](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/lib/components/chat/QueuedInputs.svelte) 可以逐筆編輯與移除。本地[看板](../apps/chat-ui/src/lib/components/ScrapyardOperations.svelte)可調整目前任務、加入或清空佇列                                                                                                                                       | 依唯一 ID 編輯和取消。已取用項目拒絕過期操作。背景取件和使用者編輯同時發生時不重複執行                                                                             |
| 7 工具進度與回答串流 | [HF 對話頁](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/routes/conversation/%5Bid%5D/+page.svelte) 處理生成中的訊息。[本地更新](../packages/server/src/http/workspace-updates.ts)由 SSE 通知再抓取資料，送到 ChatWindow 的訊息只有 ID、角色和內容                                                                                                                    | 以回合識別碼合併進度、片段與最終答案。斷線重連不重複，不把內部推理或工具原文送出，收合診斷後停止訂閱                                                               |
| 8 操作探索與復原     | 輸入區未列出 Harness 指令。專案可手打 `/help`、`/harness2`、`/undo` 和 `/rollback`，差異畫面能檢閱 checkpoint                                                                                                                                                                                                                                                                                                     | 依會話狀態顯示可用操作、比較次數和風險。復原前核對 repo、SHA、進行中工作與變更範圍，取消不改檔，完成後可追溯                                                       |
| 9 外部服務與多媒體   | [HF 輸入區](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/lib/components/chat/ChatInput.svelte) 和 [HF 對話視窗](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/lib/components/chat/ChatWindow.svelte) 包含 Hub 提及、語音、分享與側欄。本地沒有相應的 HF 帳號、轉錄及公開分享流程。部分渲染元件仍保留，尚未驗證完整產物流程 | 分開評估每個服務。錄音要求裝置同意並可刪除，分享只允許核對後的去識別化快照且可撤回，外部請求須獲准。沒有服務端契約時不顯示可執行按鈕                               |

## 每次補一項的完成條件

- 用最小輸入保存先前缺口，註明版本。例如在 v0.18.0 開啟已配對的專案對話，預期選單能查看 MCP 名單，實際只有主題、專案、任務與裝置等入口。核對 [HF 管理器](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/lib/components/mcp/MCPServerManager.svelte) 和 [HF 選取狀態](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/lib/stores/mcpServers.ts) 後，確認由哪個 Harness 服務持有狀態。
- 同步修改共享契約、服務端授權、Web 代理與元件，分別測試成功、拒絕、失敗重試、重啟、手機窄螢幕和切換對話。管理頁關閉後應回到原草稿與位置。
- 將測試 ID 寫進[瀏覽器清單](../apps/chat-ui/scripts/port-coverage.ts)和[選測規則](../scripts/staged.mts)，更新來源、契約、能力、缺口與回歸測試。用 `npm run ports:check -- --list` 核對，再依本地 precommit 結果標示完成。沒有執行過的操作仍列為待驗證。
