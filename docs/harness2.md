# Harness² 任務比較

在已連接專案、已核准計畫的對話中輸入 `/harness2 sequential 1`。每個待執行任務會從同一份工作樹快照跑四次。適合想比較不同工具策略的工作。日常執行預設沿用 adaptive。

本版依 [Google Research Harness² 固定版本](https://github.com/google-research/harness2/tree/6868817518876de8fd170c6a8354daca273b6191) 的[實驗設計](https://github.com/google-research/harness2/blob/6868817518876de8fd170c6a8354daca273b6191/docs/EXPERIMENTS.md)與[論文第 2 節](https://arxiv.org/html/2610.14224v1)獨立實作。上游採 Apache-2.0。Scrapyard 使用自己的 TypeScript 排程器、TOON、DSH、工作樹和驗證器，沒有收錄上游原始碼、提示、評測題庫或產出。來源、契約、能力、缺口與測試見[移植清單](../references/upstreams.yaml)。

## 執行方式

| 入口                  | 操作                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| Web 或 VS Code 主對話 | `/harness2` 使用 manifest 設定。用 `/harness2 parallel 2` 或 `/harness2 sequential 2` 指定這一次的模式和預算 |
| VS Code 0.11.0        | 執行 **Scrapyard: Run Harness² (ACT)**，選單輪、循序兩輪或平行兩路。按 Esc 取消                              |
| 監控頁                | 在 `/monitor` 的執行模式選 Harness²，再執行 ACT                                                              |
| HTTP                  | 將下方 JSON 送到 `POST /v1/sessions/{sessionId}/act`                                                         |
| WebSocket             | 使用 `session.act`，在同一組參數內加上 `sessionId`                                                           |
| TypeScript            | `client.act(sessionId, { profile: "harness2", harness2: { mode: "sequential", k: 1 } })`                     |

```json
{ "profile": "harness2", "harness2": { "mode": "parallel", "k": 2, "seed": 401 } }
```

`k` 可選 1 到 3，預設 1。每題完整比較要執行 `4 × k` 次，每次包含多次模型請求，提早取消或超過預算會中止。平行模式最多同時執行兩次。一般執行可用 `/stop` 中止。只會執行目前能接手的任務，已經開始的普通 ACT 不會切換成 Harness²。若啟用背景工作者且想讓它自動採用這個模式，可以明確設定伺服器的 `SCRAPYARD_EXECUTION_PROFILE=harness2`，請先考量用量。

工作樹的 `scrapyard.manifest.yaml` 可設定 `meta_harness.harness2` 下的 `mode`、`k` 和 `seed`，請求內指定的欄位優先。設定本身不啟動比較。種子用於決定策略順序和同分選擇，正式服務不會改變模型抽樣參數。

## 查看最近一次比較

[圖解與 Glimmer 實測](self-improvement-0.64.md)收錄完整的失敗與採用紀錄。Web 與 Orca Web 在「工作詳情 → 任務看板 → Harness²」顯示最近有紀錄的一次任務。VS Code 執行 `Scrapyard: Show Harness² Comparison`。每一列顯示策略、結果、tokens、時間與失敗訊號。核准、寫回和可沿用策略分開標示。一次候選可能先出錯再成功。

在 HTTP 呼叫 `GET /v1/sessions/{sessionId}/refinement`，或使用 `client.refinement(sessionId)`。已附加該對話的 WebSocket 可呼叫 `session.refinement`。沒有試驗時回傳 `null`。每次最多十二列，不回傳內容、差異、檔案路徑或經驗庫識別碼。新試驗一旦留下第一筆紀錄，便不顯示舊的採用結果。較早事件未寫入比較原因時保持空白。

「工作區與同步 → 建立審查分支」需 ACT，會提交現有工作樹並在本機建立分支。同名衝突需另取名稱。保持乾淨且指向相同提交的重試可安全重複。推送和合併需要另外核准。一般工作區可使用此操作，不限於 Harness²。

## 一個任務如何收斂

| 階段       | 執行內容                                                                               | 留下的證據                                           |
| ---------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 基準       | 固定當下的 Shadow Git 快照、角色與模型，獨立跑 k 次                                    | 每次執行的版本、驗證、失敗訊號和用量                 |
| 提案與探測 | 配對比較通用策略和領域策略。前者可要求先成功讀取再修改，後者可優先嘗試已授權的語意改名 | 原始基準、實際可見工具和策略效果                     |
| 合成       | 保留有對照支持的改動，沒有改善就保留原策略。每份合成策略重新執行一次                   | 參照過的試驗序號、採用策略與新結果                   |
| 寫回       | 僅從通過驗證的合成結果中選一份，核對前後工作樹內容                                     | 伺服器事件中的基準與採用序號、最終策略和可轉移的經驗 |

平行模式讓每份合成都看到相同的探測池。循序模式會帶入先前執行紀錄與未退步的合成策略。比較優先看是否通過驗證、失敗訊號是否減少。當兩份已驗證的 diff 位元組相同、失敗數也相同時，才將超過 5% 的 token 節省當成改善。單次耗時不參與選擇。選擇的是已經跑過的結果，不另合併不同候選的程式碼。

第二層使用 SQLite 的追加式事件。依專案路徑、任務領域、Coder 與 Verifier 模型、模式、預算及種子分開，同一服務裡同一組任務依序執行。每題開始時讀取最近八筆採用紀錄。只有探測與合成重跑都支持的策略 ID 能影響下一題的提案順序。基準保持原樣。重啟後仍能查詢，不會把其他任務的提示、補丁或錯誤全文送進新任務。

## 失敗和安全邊界

- `HARNESS2_TRIAL` 對應一次執行，可按 run ID 搜尋 `KERNEL_FAILURE`、`MODEL_RESPONSE_REJECTED` 和工具失敗結果。`failures` 是這些事件的筆數，同一次操作可能產生多筆。即使最後成功也會保留。
- `HARNESS2_ADOPTED` 只在核對寫回結果後產生。`adopted` 是本次採用策略，`supported` 是可影響其他任務的子集。空陣列表示此次沒有足夠證據。
- 每次執行使用獨立工作樹。模型工具為角色權限的子集，候選沒有終端、Git 寫入、遠端發布或 MCP 工具。專案預設的本機 hooks 依舊執行。只在信任的專案上執行，Git 工作樹不提供作業系統層級的隔離。
- 候選需通過既有 hooks、hygiene、檔案診斷差異和獨立 Verifier。候選不能修改執行 manifest 或 agent 指示。工作區或指示在比較期間改變、未產生修改、驗證未過或使用者中止時，未通過的結果不會寫回。成功結果留在 session 工作樹與 checkpoint，不自動推送。
- [MetaHarness](../packages/server/src/meta-harness.ts) 另負責設定提案與舊 patch 重播，會排除隔離探測的 patch。重播只驗證既有 patch 能否套用。

## 實測與重現

2026-12-17 在已核准的區網端點，以 `Inkling-2-Mini-UD-IQ4_XS.gguf` 重複執行繁中 TypeScript 改名案例。每次從乾淨的合成 repo 開始，將 `addTax` 改為 `withTax`，保留同名字串。種子 401，模型端限制每次輸出 900 tokens，停用額外思考。完整資料見[逐次實測紀錄](evidence/harness2-v0.13.0.jsonl)。

| 開發階段   | 模式           | 執行次數 | 模型請求 | 總 tokens |     秒 | 最終檔案與隔離檢查 |
| ---------- | -------------- | -------: | -------: | --------: | -----: | ------------------ |
| 初版單輪   | sequential k=1 |        4 |       41 |   133,457 |  66.88 | 通過               |
| 初版平行   | parallel k=2   |        8 |       79 |   264,306 |  92.14 | 通過               |
| 初版循序   | sequential k=2 |        8 |       84 |   281,170 | 141.67 | 通過               |
| 工具篩選   | parallel k=2   |        8 |       84 |   280,374 | 110.12 | 通過               |
| 工具篩選   | sequential k=2 |        8 |       78 |   258,581 | 126.52 | 通過               |
| 修補前誤擋 | sequential k=1 |        4 |       41 |   134,034 |  58.03 | 失敗               |
| 修補後重跑 | sequential k=1 |        4 |       37 |   121,590 |  62.38 | 通過               |

每列都是同一題的獨立重跑。前 3 列驗證調整前的策略，後續加入先讀再改與語意改名的工具篩選。兩種模式都能產生符合預期的修改。平行試驗中一份合成結果耗用 31,378 tokens，另一份耗用 52,066 且有 3 個失敗訊號。前者寫回，但相較基準的降幅未達 5%，沒有轉為下次任務的經驗。

**保留誤擋紀錄**　單輪比較遇到合成版曾重試一次的情況，四次驗證都成功，舊規則仍拒絕寫回。[離線重現](../packages/server/tests/harness2.test.ts)涵蓋兩條路徑。現在若重試後的 diff 與通過驗證的基準完全相同，允許寫回並保留失敗紀錄。若 diff 不同且失敗訊號增加，就拒絕寫回。重試增加不構成策略改善。

修補後的實測重跑完成，檔案逐字相符，原始 repo 未變，臨時工作樹已清除。該次合成版和基準產生相同的 diff。這批實測沒有足夠證據把策略帶到下一題。跨工作階段的學習與重啟測試另用合成回覆驗證。

總用量來自所有模型請求，含提示與回覆，沒有扣除快取。耗時包含模型、工具、工作樹與檢查時間。負載、快取與模型採樣可有波動。這些是單一案例的整合驗證，無法用來估計跨任務成功率或證明比普通 ACT 更好。

本機預提交會執行[離線回歸測試](../packages/server/tests/harness2.test.ts)與[IDE 測試](../packages/vscode-client/tests/conversation.test.ts)。實測需先將 `EVAL_BASE` 設為已核准且以 `/v1` 結尾的模型 API，在根目錄執行以下命令。

```sh
npm ci
npm run build:core
npm run --silent eval:harness2
npm run --silent eval:harness2 -- --k=2
npm run --silent eval:harness2 -- --parallel --k=2
```

設定 `EVAL_MODEL` 可指定已核准本機服務公開的完整模型 ID，程式會檢查服務清單與每次回應的模型名稱。省略時沿用原本的 Inkling 檔名比對。勿在版控或測試輸出放入主機或金鑰。

[實測程式](../packages/server/tests/live-harness2.ts)建立暫時的合成專案和固定計畫，依正常 ACT 流程核准，連接真實 Coder 和 Verifier。每次執行送出合成文字、角色說明與工具規格，輸出統計至標準輸出，逐次摘要至標準錯誤。程式會另外逐字比對檔案、檢查越界變更、原專案與工作樹清理，任一失敗以非零狀態結束。每輪最多 64 × k 次請求，限時 240 × k 秒。

## 還沒移植的部分

目前由有界規則選擇和合成策略，調整工具指引、執行順序、可見工具與過往經驗。尚未實作模型自由編輯八類元件、上游匿名評選器、OpenCode／Codex 外部執行器、三個外部基準評測或未完成任務內逐次接續。這些差異已列入[移植清單](../references/upstreams.yaml)並附驗收條件。
