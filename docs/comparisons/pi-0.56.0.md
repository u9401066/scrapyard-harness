# Pi 比對回查與 Agent 組裝實驗

2026-12-18，以 [Scrapyard v0.56.0](https://github.com/u9401066/scrapyard-harness/tree/v0.56.0) 回查早先 v0.43.0 報告的本機缺口。Pi 的對照版本仍是 [v1.10.0](https://github.com/earendil-works/pi/tree/23b38e60d3506a7fefc2b31db65e680f4d7a8350)。本次只重播 Scrapyard 的已編譯產物，使用記憶體 SQLite、合成任務、替身工具與模擬 HTTP，不連外、不改專案、不比較模型品質。文中程式連結固定在這次重播的版本。

## 先分開四個狀態

規則是否命中、角色是否有資格、模型實際拿到哪些工具、工具是否成功各自有不同證據。這四個問題都能從組裝圖追溯，使用者才能知道多裝一個外掛有何效果。保留既有事件、權限檢查和可重播的工作版本。

## 0.43 報告逐項重播

| 原案例                         | v0.56 實測結果                                                                                                    | 證據和下一步                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 第一次寫入的成功收據到達時取消 | 寫入 1 次、收據 1 次、中止 1 次，未啟動第二次寫入                                                                 | [Kernel](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/kernel/src/index.ts#L76-L126) 與 [測試](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/kernel/tests/kernel.test.ts#L51-L80)。已啟動的外部工作仍須逐類驗證停止效果                                                                                                                                                                                             |
| 等待核准時排入後續工作         | 仍只有原本 1 個步驟，領取為空，核准遭拒，清空後才能核准                                                           | [核准檢查](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/workflow/engine.ts#L378-L404) 與 [workflow.forkreview](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/tests/planned-workflow.test.ts#L512-L578)。該測試另保護複製工作樹後重啟仍須重新核准                                                                                                                                                 |
| ACT 唯一步驟暫緩後排入工作     | 領取為空，後續工作仍有 1 筆等待，原任務表仍只有 1 筆                                                              | [領取交易](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/store/event-store.ts#L1483-L1524) 會檢查所有步驟完成狀態                                                                                                                                                                                                                                                                                                              |
| 出列後注入無效租約             | 2 筆仍在等待，0 筆實際出列收據，原任務數維持 1                                                                    | [回滾測試](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/tests/planned-workflow.test.ts#L580-L598)。另測相同內容重送得到 2 個 ID，合法領取後共有 3 個工作步驟，原計畫仍為 1 個。已支援獨立追加，仍缺少可重送的客戶端識別碼                                                                                                                                                                                                         |
| 429 且 Retry-After 設為 7 秒   | PLAN 1 次請求，ACT 於約 1、203、603 毫秒共 3 次。401 各 1 次。ACT 於等待中要求取消，約 23 毫秒中止，總共 1 次請求 | [ACT](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/model/openai-agent.ts#L365-L413) 有可中止的退避，沒有遵循伺服器等待值。[PLAN](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/model/openai.ts#L108-L133) 與 [聊天](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/http/app.ts#L162-L178) 在 HTTP 失敗時丟出錯誤。聊天僅核對程式。時間只用於檢查這組合成延遲 |

[排隊契約](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/protocol/src/tools/controls.ts#L9-L28) 只收內容及來源。[出列和建步驟](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/store/event-store.ts#L2098-L2164) 在同一交易中完成，但兩種事件無共同索引。建議下一步加入逐筆編輯、撤回、由收據追查任務，並保留不同 ID 即使內容相同也能刻意排兩次的行為。對同 ID 同內容重送、同 ID 換內容、跨裝置撤回與重啟復原分別驗收。

## 外掛條件的離線實驗

使用 [ToolRouter](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/agents/tool-router.ts#L105-L223) 和內建 Coder，設定 GitHub 與 MCP 供應器可用，只記錄路由候選工具。未開啟連線、未呼叫外掛。下表不能視為越權執行的證明。

| 合成情境                             | 命中額外群組 | 候選工具數 |
| ------------------------------------ | ------------ | ---------- |
| 明確要求 GitHub 與 MCP               | GitHub、MCP  | 12         |
| 明確禁止 GitHub 與 MCP               | GitHub、MCP  | 12         |
| 只用行內程式碼展示 Git 和 MCP        | Git、MCP     | 13         |
| 只有驗收條件提及 Git、GitHub、MCP    | 三組都命中   | 16         |
| 中文要求檢查版本歷史、定位競態與死鎖 | 無           | 7          |
| 中文禁止改名                         | 無           | 7          |

同樣明確要求 MCP，Explorer 只多了搜尋，Coder 多了搜尋和呼叫，Verifier 一個也沒增加。三個角色的群組欄位卻都標記 MCP。現有 [Assembly](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/plugins/assembly.ts#L40-L76) 可查成功、失敗、重複阻擋。[執行器](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/agents/multi-agent.ts#L1637-L1664) 與 [模型路由](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/model/router.ts#L107-L132) 還會按實驗階段和模型工具數上限縮小清單。

1. 將意圖出處、功能已啟用、角色限制、會話停用、精簡模式、實驗階段與模型上限分開顯示。預覽使用與正式執行相同的條件。框選驗收文字、程式碼、否定句及中英文肯定句作固定回歸，拒絕規則優先。
2. 每輪只保留公開能力 ID 與固定原因類別。對批准範圍外的工具仍在執行前再次拒絕。對照 [integrations.plugins 與 integrations.goals](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/tests/integrations.test.ts#L260-L403)，驗證回覆途中撤權。關閉後不可借助配方、自動路由或額外驗證員恢復權限。
3. 除命中率外，對照同題首次成功、實際授予工具數、無效工具請求、拒絕正確率、時間與 token 成本。這組數據目前只能證明選工具的偏差，無法宣稱提高完成率。

## 技能與套件生命週期

以讀取量量測內建結構審查技能，[技能目錄探索](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/plugins/src/agent-plugin.ts#L579-L603) 就讀了 689 / 689 位元組，啟用後再讀。[skills.activate](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/plugins/tests/agent-plugin.test.ts#L212-L238) 檢查對外目錄不含正文。應加上前言長度上限、長正文不會整份讀取、啟用才讀取內容、路徑替換與前言改動重驗。

[配方](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/http/recipes.ts#L23-L45) 有工具與版本目錄摘要，能拒絕過期版本、重複標籤或跨庫套用。[啟動時載入](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/services.ts#L121-L179) 和 [會話停用](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/plugins/integration-access.ts#L55-L119) 已建立基礎。下一步可從人工審核的本機版本開始，釘選來源與內容摘要，呈現工具、可寫範圍、MCP 和供應器差異，隔離試載後才切換。驗收時測同版換內容、缺依賴、不可用的供應器、復原舊版與執行中會話不漂移。以上建議尚未驗證完整安裝或回復流程。

### 後續補丁驗證

以上量測固定於 0.56.0。後續修改技能探索器後，同一 689 位元組檔案在探索時只讀到第 377 位元組的前言結尾。內建套件共 18 個技能，診斷 0 筆。此處量測實際讀取量，尚未比較延遲。讀取器在 16 KiB 內逐位元組辨識分隔行，避免提前讀入短正文，取捨是系統呼叫次數增加。啟用已安裝技能時再核對路徑與前言，從已驗證的同一檔案描述元接續讀取正文。這不等同於固定正文內容版本。

新增的 `skills.lazyload` 用 1 MiB 模擬正文、中文前言與 CRLF 重播。第一次以不限定目錄的檔名篩選也比對到工作樹舊副本。限定套件後確認 CRLF 使說明欄尾端殘留一個 CR。修正分隔行判定後，外掛載入器的 18 項測試及伺服器的 `integrations.catalog`、`integrations.skills` 皆通過，並完成套件 TypeScript 編譯、Biome 與差異檢查。未執行全庫套件或真實模型。
