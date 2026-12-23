# 失敗後，下一次嘗試值不值得

[v0.69.0 的 Inkling 原始收據](evidence/arena-inkling-v0.69.0.jsonl)中，Scrapyard 完成 36 次試驗中的 29 次。其餘 7 次都出現截斷，沒有改動檔案、沒有完成回覆，且具備完整用量。這裡固定這 7 組題目與種子，量測第二次嘗試要花多少資源，以及能補回幾次。

三組都從原始合成工作區開始，沒有匯入先前的工具參數、對話或修改。每個題目與種子的組合輪流調整三組順序。七組配對中，`repeat` 先跑三次，另外兩組各先跑兩次。

| 組別      | 模型    | 題目與指示                                                |
| --------- | ------- | --------------------------------------------------------- |
| `repeat`  | Inkling | 保留原始題目，量測原模型再跑一次的效果                    |
| `minimal` | Inkling | 同題加上縮小 unified diff、限制上下文和避免整檔重寫的指示 |
| `glimmer` | Glimmer | 沿用原始題目，只換模型                                    |

每次嘗試使用相同版本的 Scrapyard、相同種子及同一組工具與評分器。每次回應固定上限 1,024 個輸出 token，每次試驗上限 8 個請求、8,192 個輸出 token、90 秒。限制與[第一階段的固定額度組](agent-arena.md)相同。模型會知道固定上限。評分沿用原始 52 個檢查，未加入後續的額外題目。

## 執行

請使用已依根鎖檔安裝、完成 `npm run build:core` 且備有[評測隔離容器](agent-arena.md)的工作區。所有實測都限定獲准的本機或私網原生模型入口，環境變數只傳入完整的 `/v1` 基底與實體模型 ID。請勿在位址中含入憑證。

| 命令                                  | `EVAL_BASE`、`EVAL_MODEL` | `EVAL_RESCUE_BASE`、`EVAL_RESCUE_MODEL` | 範圍                          |
| ------------------------------------- | ------------------------- | --------------------------------------- | ----------------------------- |
| `npm run eval:arena -- --rescue`      | Inkling                   | Glimmer                                 | 7 組配對 × 3 種處理，共 21 筆 |
| `npm run eval:arena -- --rescue-full` | Glimmer                   | 不使用                                  | 原 12 題 × 3 個種子，共 36 筆 |

兩個命令都核對固定的歷史檔案 SHA-256 及模型 ID 雜湊，逐一檢驗正反控制、JSON 與串流工具契約。每個模型請求前都會重查原生模型清單。偵測到代理服務或委派標頭會停止。可安全記錄的嘗試會先寫入新檔。每次執行產生獨立的 `data/agent-core-eval/arena-*/trials.jsonl`，保留失敗與原始資料。

將新檔路徑設為 `receipt`，即可離線重算。

```sh
npm run eval:arena -- --score-rescue "$receipt"
```

若已有同一幣別的每百萬 token 單價，可按 Inkling 輸入、Inkling 輸出、Glimmer 輸入、Glimmer 輸出的順序附上四個非負數。

```sh
npm run eval:arena -- --score-rescue "$receipt" \
  "$INKLING_INPUT" "$INKLING_OUTPUT" "$GLIMMER_INPUT" "$GLIMMER_OUTPUT"
```

單價只參與本次回算，收據不保存價格。以回報的輸入及輸出用量估算金額，快取輸入計入輸入總數。沒有價格時，金額留空。若有請求缺少用量，該組 token 與金額總計留空。

## 判讀

- `before` 保留原始 29 次成功。`recovered` 是該組嚴格補回次數。`solved` 以原始成功加上該組補回計算。三個方案之間不能相加。`verified` 單獨統計通過程式驗收的修改。
- `wins`、`losses` 按同題同種子與本版 `repeat` 比較。新執行器、服務負載與模型服務可能都已改變，歷史失敗不能直接歸因於模型。
- `extraTokens`、`extraMs`、`extraCost` 包含該組所有補救嘗試，連同仍未解決的題目。每次成功補回的平均增量用各總額除以 `recovered`。沒有補回時，三個平均數均為 `null`。耗時是試驗累計，包括工作區建立、請求及工具，另行執行的控制、前置探測和容器驗收不計入。
- `totalTokens`、`totalMs`、`totalCost` 分別累加原始 36 次與該組 7 次。用戶若只想看單次交付成效，可查看獨立的 `glimmer-full` 全題表。它不參與補救分數。
- 七組歷史失敗只涵蓋 `escapes`、`dedent`、`revision` 三題。這是指定失敗樣本的工程試驗，無法推估所有任務的自動切換收益，實驗也不會改動正式派工設定。

## 離線回歸

```sh
npx --no-install vitest run --config packages/server/vitest.config.ts packages/server/tests/rescue.test.ts
```

`arena.rescue.matrix`、`arena.rescue.score`、`arena.rescue.full`、`arena.rescue.boundary` 分別檢查原始資料與順序、成本及失敗、全題分表與原生入口。測試只用離線資料與拋棄式本機假服務。

## 實機觀察

[原始 21 筆合成收據](evidence/arena-rescue-v0.72.0.jsonl)保留重試與傳輸失敗。執行環境為 v0.70.0 核心與本版評分器。七筆來自三種題型，種子為重複試驗。總交付欄沿用歷史首輪的 29 件，其餘 29 件本輪未重跑。

| 組別    |  補回 | 合計交付 | 傳輸失敗 | 額外 token | 額外秒數 | 每件補回 token | 每件補回秒數 |
| ------- | ----: | -------: | -------: | ---------: | -------: | -------------: | -----------: |
| repeat  | 2 / 7 |  31 / 36 |        2 |     缺用量 |  249.966 |         缺用量 |      124.983 |
| minimal | 2 / 7 |  31 / 36 |        3 |     缺用量 |  229.497 |         缺用量 |      114.749 |
| glimmer | 6 / 7 |  35 / 36 |        0 |     58,491 |   89.583 |          9,749 |       14.931 |

傳輸失敗會減少可觀察到的成功，缺少收據時整組 token 不推估。不同模型的等待時間包含服務負載，不能從這組數字推論模型在所有任務上的能力。未提供費率，金額未知。
