# 分層壓縮與證據回查

當 Agent 已讀過一份規格，幾輪後才發現缺少其中一個數字，應該能查到**當時讀到的版本**。v0.23 在執行期間為可安全保留的工具結果建立短效索引。即使工作樹的檔案已被修改，舊證據仍指向舊內容。要看現在的檔案，仍須按一般路徑重新讀取。

## v0.25 壓縮偏好與掛鉤

Web 專案的「任務看板 → 上下文」可選「節省用量」、「平衡」或「保留細節」。節省模式最遲在 55% 開始整理、保留近期回合的目標減半，超過一批後即可縮減舊工具。平衡使用原預算。保留細節會將近期目標加倍，空間足夠時保留最近兩批。每次變更只影響這個對話，執行中也會在下步從原始觀察重建。還原預設不會刪歷史。

`scrapyard-toon` 1.2 的宣告式掛鉤位於 `io.scrapyard.harness/extension.json` 的 `messageCodec.workingMemory`。壓縮前的 `beforeCompact.keepBatches` 可要求保留 0 到 8 批，壓縮後的 `afterCompact.minimumSavingsPercent` 設定 0 到 65 的最低節省百分比，預設 3。兩者不接受程式、指令或外部網址。硬上限或模型溢位時優先保護可用視窗。

讀 `GET /v1/sessions/:id/context` 後，用 `POST /v1/sessions/:id/context-policy` 傳送以下其中一個物件。使用目前的版本或待處理序號，過期回傳 409。關閉 inherit 會停止帶入分支繼承引文，已複製的對話文字照常保留。設定與取消均以新事件記錄。

```json
{ "action": "set", "version": 0, "profile": "compact", "inherit": false }
```

```json
{ "action": "reset", "version": 1 }
```

```json
{ "action": "cancel", "requestSeq": 123 }
```

## v0.24 分支記憶

v0.23 的重現案例在首輪要求「請保留繁體中文」後追加 28 輪問答，再建立分支。最近 50 則文字仍在，最早的要求卻完全消失。v0.24 為新分支建立有來源的引文，記在建立事件內，重啟、再分支或切換對話無須重新存取父對話。每類最多四則、每則最多 200 字元，僅從複製範圍之前的成功問答取材。一般聊天依剩餘預算放入引文，標記為歷史資料。

編輯或重新產生回覆時，從原問題之前截斷。摘要排除失敗、診斷、附件問答、斜線指令及分支點後的資料。具名欄位以新值取代舊值。整理分支不會傳遞工具授權、工作樹或執行中的證據。原對話未改寫，既有分支不回填。`context.lineage` 和 `context.branchcut` 覆蓋跨代、兄弟隔離、重啟及過期值。

## 使用方式

- 在 Web 專案對話開啟「任務看板 → 上下文」。按「壓縮上下文」或傳送 `/compact`，下個有新工具結果的模型步驟會處理要求。按「重新整理」查結果。沒有執行中的任務時，要求會等待。相同對話的新要求會取代尚未處理的舊要求。
- 在一般聊天輸入 `/compact`，立刻取得摘要範圍和保留回合數。原訊息仍可在逐字稿閱讀。附件不能搭配斜線指令。
- 看板顯示最近一次成功壓縮的估計用量及執行當時的回查能力，另列自動、手動、溢位與修復次數。若無法縮短，保留原內容並說明原因。以下為測試資料，用於展示畫面。

![桌面版的上下文預算、證據可用數量和壓縮統計](images/context-panel.png)

<img width="315" src="images/context-mobile.png" alt="手機任務看板中的上下文操作和用量">

## 模型實際看到什麼

| 階段       | 做法                                                                                    | 保護的內容                                                                               |
| ---------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 清除格式   | 終端成功結果移除 ANSI 控制碼、分隔線、純進度列及過多空行                                | 原始程式碼、錯誤、數值、工具參數和核心觀察保持原狀                                       |
| 單筆過長   | 在 TOON 截取首尾前，先嘗試保存合格輸出，附上原文識別碼或不可保存的原因                  | 超出 8,000 字元時仍能定位中段。工具本身已省略的部分無法復原                              |
| 較早的工具 | 預設最近三批維持原有詳細程度。更早且至少 800 字元的輸出，只有可縮短時才改用摘錄         | 優先選中英文限制、決定、錯誤和驗收條件，每筆最多三段                                     |
| 工作狀態   | 依預算保留最近完整批次，較早部分改放 Git 狀態、差異、驗證、最近三筆推理檢查點與來源索引 | 不拆平行呼叫和回應。每次從原工具結果重建引文，避免反覆摘要引起漂移。使用者指示仍獨立傳入 |
| 找回細節   | 以同一個 `filesystem.read_file` 查詢證據總目錄或單筆原文                                | 不需要再執行產生結果的工具。剛回查的頁面會先交給模型                                     |
| 溢位       | 只有 HTTP 400、413 或 422 明確指出上下文過長時，才嘗試再縮短並重送一次模型請求          | 不重跑工具、補丁或核准。當次附件不重送。無法縮小或仍超過硬上限時回報錯誤                 |

一般聊天依完整問答配對，略過失敗、未完成回合及壓縮回條。舊需求、決定、事實保留角色和來源事件序號，每類最多四則，每則最多 200 字元，合計估計不超過 2,048 tokens。同一角色的同名欄位以較新值為準。原始訊息和手動分界保存於事件紀錄，重啟可重建。一般聊天沒有工作樹工具，不能用程式任務的證據索引。

## Agent 怎麼回查

下列為同一工具的示意輸入。每個物件各呼叫一次，實際識別碼與位置取自上一步。若摘要已附來源，可以跳過第一步。

```json
{ "path": "evidence://index", "query": "Locator:" }
```

索引只回傳命中的識別碼、原工具名稱、總長和第一次命中位置。可省略查詢列出所有合格來源。每頁最多八筆，索引的 `offset` 以結果筆數計。

```json
{ "path": "evidence://0123456789abcdef0123456789abcdef", "query": "Locator:", "limit": 40 }
```

單筆可用字面搜尋、從 1 起的 `startLine` 和 `endLine`，或從 0 起的 UTF-16 `offset`。以 `nextOffset` 接續，預設每頁 2,048 字元單位，最多 4,096。回傳 SHA-256、行號、總長及命中資訊。找不到時 `matched` 為 false，沒有權限或已過期則拒絕讀取。回查文字是歷史資料，不能授予權限或覆蓋目前指示。

### 保存範圍

- Schema 9 的 SQLite 暫存表只容許同一對話、執行、角色、有效租約和工作樹身分讀取。讀取和搜尋都重新檢查原工具及讀檔權限，並比對內容雜湊。執行終止、切換工作樹、工作階段結束時清除，單筆最長 30 分鐘。每次執行最多 32 筆、合計 1 MiB，每筆最多 128 KiB，全庫最多 512 筆。
- 納入符合條件的檔案、目錄、程式搜尋、Git 狀態與差異，以及 Act 模式允許的終端結果。純文字檔保存當時工具回傳的文字。結構化輸出保存允許欄位的 JSON，終端只保存過濾後的 stdout、stderr、退出碼及逾時旗標。
- 排除工具參數、命令、未處理的終端日誌、MCP、技能、失敗結果、回查結果、疑似敏感路徑與憑證。配額用盡或拒存時不提供虛假識別碼。規則無法識別所有機密，請保護資料庫、日誌和備份。清除暫存列不會改寫原有事件，也不代表 SQLite 檔案或備份已安全抹除。
- Web 的 `GET /v1/sessions/:id/context` 傳送用量、計數與狀態，另可帶有該分支繼承的可見對話引文及其來源序號，不傳工具原文、證據識別碼或系統提示。Web 代理對 `POST /v1/sessions/:id/compact` 只回傳對話 ID、排隊結果與要求序號。單一執行完成後不能從其他 Agent 或瀏覽器重開證據。

## 部署設定

| 伺服器環境變數                       |   預設 | 用途                                           |
| ------------------------------------ | -----: | ---------------------------------------------- |
| `SCRAPYARD_CONTEXT_WINDOW`           | 64,000 | 須配合模型實際視窗及服務分配的大小             |
| `SCRAPYARD_CONTEXT_RESERVE_TOKENS`   |  8,192 | 未指定時最多預留視窗的四分之一，必須小於視窗   |
| `SCRAPYARD_CONTEXT_KEEP_TOKENS`      |  4,096 | 近期完整批次的目標預算，實際數量視剩餘空間而定 |
| `SCRAPYARD_CONTEXT_TRIGGER_RATIO`    |   0.75 | 用量達視窗比例或先碰到回覆預留線就檢查         |
| `SCRAPYARD_COMPACTION_TRIGGER_CHARS` | 48,000 | 額外保留的工具文字觸發門檻                     |

程式任務的模型路由可在 `harnessProfile` 覆寫 `contextWindow`、`reserveTokens`、`keepRecentTokens`、`compactionTriggerRatio`。工作樹 `scrapyard.manifest.yaml` 的 `kv_cache_policy.compaction_trigger_ratio` 優先於路由比例，`llama_cpp.watermarks` 的 `soft_compaction_ratio` 和 `sweet_spot_tokens` 會提早觸發，`prune_tool_output_after_turns` 覆寫舊批次縮減時機。內建 [TOON 外掛](../plugins/scrapyard-toon/io.scrapyard.harness/extension.json) 限制索引和單筆長度。一般聊天使用伺服器預算。

估計包含工具定義、任務、訊息、指示和結果。非 ASCII 文字單獨估算，Agent 收到合理的前次 prompt 用量後也會用來校正觸發。這些估計無法代替各模型的 tokenizer 或帳單。

## 比較與證據

| 參考                                                                                                                                                        | 已加入                                         | 還有差異                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------ |
| [Pi](https://github.com/earendil-works/pi/blob/2f5b9b232ba0e1fc7d0669979dd67c27c81acd02/packages/coding-agent/docs/compaction.md)                           | 預留、連續與手動壓縮、超限恢復                 | 已有分支引文，已提供宣告式掛鉤，尚待分支樹導覽         |
| [OpenCode](https://github.com/anomalyco/opencode/blob/ce279199f8c63c2717e5c9b88089935b88d37b9a/packages/core/src/session/compaction.ts)                     | 依預算保留近期交換，精簡舊工具，另加入原文回查 | 沒有預先呼叫背景摘要模型                               |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/d2cc59adf56107c77deb2bf633a1d4e4886e954a/packages/core/src/context/chatCompressionService.ts) | 保留最新問答，拒用變長的工作狀態               | 以原句擷取和預算檢查控制失真，沒有額外的模型生成與覆核 |

只獨立實作互動及工作流程。來源、授權、契約和回歸編號見[移植清冊](../references/upstreams.yaml)。來源引文可能漏掉沒被規則選中的重點，須利用原文回查確認。

[失敗紀錄及配對實驗](failure-evidence.md#v0220-壓縮後遺失早期限制)涵蓋七次讀檔後保留限制、修改檔案後查回當時數值、連續壓縮和真實 DSH 權限。模型回覆使用固定輸入。可在 repo 根目錄重跑。

```sh
node_modules/.bin/vitest run --config packages/server/vitest.config.ts --silent=false \
  packages/server/tests/context-compaction.test.ts packages/server/tests/context-evidence.test.ts \
  packages/server/tests/chat-memory.test.ts packages/server/tests/agent-messages.test.ts
```
