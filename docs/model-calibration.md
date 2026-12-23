# 原生工具格式校準

這項實驗只問一個問題。面對固定讀檔題，模型是否能穩定送出可驗證的原生工具呼叫？收到回覆後只驗格式，不執行工具、不開啟工作目錄、不轉送給其他 Agent。程式修改能力和完成率另見[程式題實驗](agent-arena.md)。

## 執行與離線重算

在已依根鎖檔安裝並完成 `npm run build:core` 的工作區執行。只有實測需要 `EVAL_BASE` 和 `EVAL_MODEL`。前者須為核准的本機或私網 OpenAI 相容服務，路徑以 `/v1` 結尾。後者須是原生模型清單中的唯一實體名稱。省略驗證資訊，避免把位址或憑證寫進文件。

```sh
npm run eval:arena -- --calibrate
npm run eval:arena -- --score-calibration "$receipt"
```

第一個命令印出新建的 `data/agent-core-eval/calibration-*/trials.jsonl` 路徑。將該路徑設為 `receipt` 後執行第二個命令，可在沒有模型的環境重算。每個請求前都核對原生目錄。拒絕虛擬 Agent、代理路由及重新導向，遇到委派回應標頭時記錄 `boundary` 並停止。保留失敗收據，重跑另開新檔。

## 配對方式

固定題只宣告 `read_file`。檢查單一呼叫的函式名、精確參數、工具結束原因及用量。串流會合併分段函式、參數和文字，並要求收到 `[DONE]`。以工具 XML 開頭的文字一律標記為 `xml`，不從文字還原呼叫。

| 因子     | 設定                                                                             |
| -------- | -------------------------------------------------------------------------------- |
| 種子     | 641、859、1061                                                                   |
| 推理參數 | 省略 `reasoning_effort` 或明確傳 `none`                                          |
| 工具選擇 | `auto` 或 `required`                                                             |
| 回應     | JSON 或 SSE 串流，串流要求包含用量                                               |
| 固定條件 | `enable_thinking=false`、溫度 0.15、最多 256 個輸出 token、35 秒、回應最多 1 MiB |

每個種子有八種條件，合計 24 次。固定種子、工具選擇和回應格式後，相鄰兩次只改推理參數。每個種子輪換區塊，兩種先後順序都有覆蓋。沒有重試，也沒有清除服務端快取。

## 如何讀結果

- `native` 計格式合格次數。`ready` 再要求單筆有效用量，輸入介於 1 到 32,767，輸出介於 1 到 256。同格式與工具選擇下，`wins`、`losses` 逐種子與省略推理參數時的 `ready` 比較。
- `xml`、`invalid`、`truncated` 分別為文字工具標籤、非預期格式與長度截斷。`errors` 包括回應損壞、過大、HTTP、傳輸及逾時，`timeouts` 是其中的逾時次數。
- `measured` 是該組有有效用量的次數。任一次沒有有效用量，該組輸入、輸出總數就留空。耗時含失敗請求、回應讀取與解析，不含事前目錄核對。每組僅三筆，P95 是其中最大值，無法據此推估長期服務延遲。
- `keep-default` 表示 `auto` 省略推理參數時六次都通過。`review-none` 要求 `auto + none` 六次全過，原設定用量完整且沒有截斷，至少兩個相同種子同時在 JSON 和 SSE 出現格式失敗。其他情況標為 `inconclusive`。強制工具結果只供診斷，所有建議均須另行評估，不會改動正式設定。

收據只保留實驗版本、設定與模型的 SHA-256、配對條件、結果代碼、用量及毫秒數。省略原文、模型名稱、位址、工具輸入、呼叫 ID 和錯誤訊息。離線計分拒收缺漏、重複、順序不符、不同指紋或多餘欄位。結構驗證無法證明收據來源，公開前仍須核對原檔及出處。

## 離線回歸測試

```sh
npx --no-install vitest run --config packages/server/vitest.config.ts packages/server/tests/calibration.test.ts
```

`arena.calibration.matrix`、`arena.calibration.protocol`、`arena.calibration.score`、`arena.calibration.privacy` 分別保護配對、格式、計分及推論邊界。測試使用合成回覆，沒有連線至實體模型。

## v0.71.0 合成實測

| 模型                                                        | 合格呼叫 | 逾時 |  已知 token | 累計請求時間 | 建議     |
| ----------------------------------------------------------- | -------: | ---: | ----------: | -----------: | -------- |
| [Inkling](evidence/arena-calibration-inkling-v0.71.0.jsonl) |  24 / 24 |    0 |       4,328 |     8.130 秒 | 維持預設 |
| [Glimmer](evidence/arena-calibration-glimmer-v0.71.0.jsonl) |  20 / 24 |    4 | 15,084 以上 |   161.995 秒 | 證據不足 |

Glimmer 在第一個種子的四次 auto 呼叫均超過 35 秒，後面 20 筆合格。四次均缺用量，無法計算整批總成本。Inkling 在這組題沒有重現 XML，繼續保留文字標記、串流截斷與工具名稱不符的拒絕測試。這些測量只驗單一讀檔請求的格式。
