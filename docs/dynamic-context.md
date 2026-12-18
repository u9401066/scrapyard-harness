# 可展開的上下文

## v0.28 先看摘要

在工作樹的 `scrapyard.manifest.yaml` 指定以下設定，新啟動的程式角色才會採用。

```yaml
context_management:
  mode: brief
  brief_min_chars: 3200
```

內部 `scrapyard-context` Agent Plugin 定義範圍，Server 實作政策，`scrapyard-toon` 編碼。只有已授權、成功保存且足夠長的完整純文字讀檔會先顯示標題和原句。指定行、指定搜尋詞、失敗和無法保存的結果沿用原機制。「保留細節」略過首讀摘要。可設 `sliding` 回到逐輪縮減。

模型透過既有 `filesystem.read_file` 指定 `path` 為證據 URI，另帶 `query` 或 `offset` 與 `limit`。結果附加於後，工具資料保留原順序及型別。檔案證據只限同角色、執行、工作樹及權限，最多 30 分鐘、每次執行 32 份合計 1 MiB。變更前須重新讀取現況。參考 [CADOC](https://arxiv.org/abs/2609.37012v1) 的卡片設計，未複製論文或其他專案程式。

## v0.29 快取與批次

將 `context_management.mode` 設為 `batch`，預設每累積 6 批舊觀察才縮減，`batch_size` 可設 2–32。保留近期完整工具批次，手動、視窗不足與溢位恢復優先。`kv_cache_policy.freeze_system_prefix` 預設 true，false 允許每輪改寫舊觀察。系統指令及原生工具配對始終保留。

`GET /v1/sessions/:id/context` 的 `cache` 只統計有回報首筆輸入和有效快取數的步驟。缺值不算零，總費用仍包含重試。`meter.firstDeltaMs` 量到首段有效串流內容、推理或工具事件，包括網路時間。未接入實際推論端時不可宣稱已節省費用。

0.27 在 24 份合成檔案的離線重播中逐輪縮減改寫 21 次前綴，每六批改寫 3 次。0.28 上 `dynamic.cache` 首次無法識別批次設定。現在測試用同一串六份觀察核對前五輪的前綴，最後只折疊前三份，並區分未回報和真的零命中。

## v0.30 對話記憶

用版本化 `context-policy` 的 set 動作啟用 `recall: true`，`pins` 最多四個同對話回答事件序號。清空釘選或關閉回查會在下輪生效。Server 從 SQLite 可見問答重建分組，每八組一段，最多 512 組加釘選。略過命令、附件、失敗、憑證特徵與被同名欄位覆寫的舊值。新建對話預設關閉。

標題、回答與一次關聯查詢分別排名後融合，先帶入釘選；最多四組舊引文且受 1,024 token 估算和當次剩餘預算限制。歷史文字只作引文。實驗比較見 `dynamic.rank`，0.29 的 `dynamic.history` 不支援這項偏好。參考 HyperHierarchicalRAG 與 Lossless Claw 的設計，僅用 TypeScript 重建。沒有開啟跨專案搜尋或額外模型服務。

## v0.31 自適應、精簡與編輯格式

在對話政策選 `strategy: "adaptive"`，先顯示摘要，每六批縮減。前六次觀察中若已有兩次成功調閱，下一個符合條件的讀取先給細節，不回頭改寫舊卡。這是可重播的規則。未覆寫時沿用專案設定。0.30 尚無對話級選擇，`dynamic.adaptive` 最初拿不到證據識別碼。

`minimal: true` 取既有角色路由與搜尋、讀檔、列目錄、套用修補的交集。編輯格式可選 auto、unified、search-replace 或 whole-file，前兩種差異格式是提示偏好。整檔提案限 coder 最近完整讀取、內容未變且各不超過 6,000 字元的 LF 文字，使用既有 apply_patch 走檢查，範圍外沿用原生工具。角色工具和編輯格式在下次啟動角色時生效。0.30 的 `dynamic.edit` 缺少整檔提案指示，`dynamic.stale` 同時防守過期及部分讀檔。設計參考 [Aider 編輯格式](https://aider.chat/docs/more/edit-formats.html)。

## v0.32 實驗室

進入「工作區設定 → 實驗室」。先選角色，再勾選要移除的外掛。系統依目前授權試算可用及路由工具的差異。勾選不會修改對話。下方策略可單獨儲存，版本衝突須重新讀取，釘選前先存檔。0.31 的 Chromium 測試找不到實驗室入口，已由 `lab.compare` 覆蓋。

`npm run eval:context -- --fixture` 在隔離工作樹跑三題，三組各讀相同合成記錄。固定抽取器在全文、摘要、摘要加回查分別正確 3、0、3 題，每段輸入分別為 5576、532、592 個 JSON 字元。這只能證明指定回查補回原本遺失的數值。介面呈現的是版本基準，回歸測試會用重播結果比對。`--live` 需要另行核准的模型端點。

## v0.33 組裝與執行證據

外掛可在 `io.scrapyard.harness/extension.json` 加入 `"assembly":{"layer":"extension","maturity":"prototype"}`。layer 可用 core、guard、extension。成熟度可用 prototype、experimental、candidate、stable、deprecated、archived，未標註顯示 unknown。分類是維護者的自述，不影響信任、執行或權限。新原型先附失敗案例，晉級應附配對實驗和回歸紀錄。候選只表示有意測試升級。

`GET /v1/workspace/integrations?sessionId=…` 由已載入的外掛與角色產生資料。只彙整同一對話的核心工具回傳、工具例外、重複阻擋和過期租約回收。工具正常回傳仍可能含業務錯誤。儀表只計核心呼叫，不推算背景程序或補寫歷史成功紀錄。策略表只列出有計量事件的模型步驟，依角色分組，同類驗證員共用一組。重新整理取得最新狀態。

0.32 的 `assembly.trace` 無法發現零工具的編碼器。修正後會逐一讀取宣告，包含同時提供技能的 TOON。測試在一次失敗及一次成功讀檔後重開 Event Store，核對回收事件僅一次、其他對話為零、輸出不含參數與目標路徑。`assembly.receipt` 驗證寫入紀錄失敗不會再次執行工具。

## v0.34 查看組裝

從 [Agent 組裝圖](agent-assembly.md) 選「上下文管理」可進入證據回查試驗。顯示已載入只代表主機能提供該能力，實際選擇的策略請查實驗室中的角色樣本。
