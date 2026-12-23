# Gateway 常駐、停機與故障恢復

Harness Server 同時擁有 SQLite 事件庫、派工和本機工具。關閉瀏覽器或 VS Code 後，已核准的 ACT 工作可以繼續。Linux 的 systemd 使用者服務負責啟動與故障重啟。Web、HTTPS 入口、選配的轉送器及本機實驗排程各自有獨立的生命週期。啟用常駐不會新增工作、核准計畫、把實驗分支合併或開放對外連線。

生命週期設計參考 [OpenClaw Gateway](https://docs.openclaw.ai/gateway)、[健康檢查](https://docs.openclaw.ai/gateway/health)與[重新啟動後的恢復](https://docs.openclaw.ai/gateway/restart-recovery)。Scrapyard 以自己的事件、租約及 Git 證據實作，來源、權限及差異見[移植清單](../references/upstreams.yaml)。

## 安裝或檢查

適用於 Linux、systemd 使用者管理器、Node.js 和 Git。從固定的發行目錄啟動。先依 [README](../README.md#quick-start) 建立儲存庫目錄與相依套件。若已有服務，直接執行 `status` 和 `doctor`。安裝指令會拒絕覆寫。

```sh
npm ci
npm run build:core
mkdir -p "$HOME/repos"
node packages/server/dist/cli.js gateway install --root "$HOME/repos" --port 8080
node packages/server/dist/cli.js gateway status
node packages/server/dist/cli.js gateway doctor --port 8080
```

新安裝預設只監聽 loopback，資料目錄為 `~/.local/share/scrapyard-harness/data`。可用 `--data` 指定獨立的持久目錄。不要讓兩個 Server 共用同一個執行中的資料庫。服務讀取選用的 `~/.config/scrapyard/gateway.conf`，由管理者在主機上設定 `SCRAPYARD_MODEL_BASE_URL` 和 `SCRAPYARD_MODEL_NAME`，使用已核准的本機推論端。設定檔權限設為 0600，禁止提交。變更後執行 `gateway restart`。

`install` 建立並啟用 `scrapyard-harness-local.service`。要在登出後或首次登入前保持運作，管理者可依主機政策執行 `loginctl enable-linger "$USER"`。`doctor` 會核對 linger、常駐服務、看門狗、啟動、資料庫、排程及模型。失敗時傳回非零結束碼。`status` 僅檢查使用者服務。`start`、`stop`、`restart` 由同一個 CLI 送交 systemd，沒有遠端啟停 API。

## 判斷現在能不能接工作

| 探針            | 正常條件                                                              | 異常時的判斷                                    |
| --------------- | --------------------------------------------------------------------- | ----------------------------------------------- |
| `GET /healthz`  | HTTP 事件迴圈可回覆                                                   | 連不上時查主程序及監督器                        |
| `GET /startupz` | Fastify 已就緒且未開始停機                                            | 啟動未完成或正在停止                            |
| `GET /readyz`   | 啟動完成、SQLite 可查且未設為唯讀、啟用的排程有進度、預設模型在清單內 | 回傳 503 和布林摘要，不顯示路徑、模型名稱或憑證 |

`continuous=false` 表示手動派工，`doctor` 會指出不符合常駐自動派工需求。模型檢查只讀本機 `/models` 清單，限制為 2.5 秒、256 KiB，10 秒內共用一次結果。它不送出提示、不測生成品質，也不證明所有角色路由都可用。SQLite 檢查不在正式資料庫做測試寫入。舊有 `/health` 含本機診斷資訊，僅供可信任的管理網路使用。

服務預設失敗後 3 秒重啟，180 秒最多啟動 5 次。主程序定期透過 `systemd-notify` 回報。排程掃描進度超過 60 秒或三個掃描週期的較大者才視為停滯。事件迴圈被凍結或排程停滯時，停止回報。systemd 等待 90 秒後終止並依政策重啟。模型離線只會使就緒檢查失敗。若達到啟動限制，先修復設定、磁碟或相依服務，再執行 `systemctl --user reset-failed scrapyard-harness-local` 及 `gateway start`。

## 停機和重啟

遇到 SIGTERM 或 SIGINT，Server 先拒絕新派工、停止取下一個節點、結束事件串流，等待當前工作收尾，最後關閉工具與資料庫。暫停的等待者不會自動解鎖。systemd 最多等待 120 秒。超時或斷電後走同一套復原程序。正式升級前仍應確認沒有執行中工作，備份 SQLite 並檢查完整性。

任務每 20 秒續租，租期 60 秒。啟動後按掃描週期處理過期租約。程序已回應 HTTP 不代表上一個租約已到期。

| 中斷位置                         | 自動處理                                                                                                                       | 人工核對                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| 尚未開始任何可能寫入的動作       | 回到待派工，遵守 ACT、依賴、人工暫停與節點暫緩                                                                                 | 檢查嘗試次數                                   |
| 已記錄寫入意圖，沒有可靠完成證明 | 標記 `BLOCKED`，保留工作樹，不自動重送                                                                                         | 查檔案差異、工具收據及外部狀態後才決定是否重試 |
| Git 成功，SQLite 尚未寫入完成    | 核對原計畫、派工、檢查點、所屬工作樹、分支尖端、單一父提交、完整樹、唯一收據和乾淨狀態。全部吻合才補記 `DONE` 與合法的下游指引 | 任一不符即停下來                               |
| 任務已完成，執行紀錄尚未收尾     | 補記執行狀態，保留原任務及事件                                                                                                 | 無需重送                                       |

`TASK_EFFECT_STARTED` 和 `TASK_COMMIT_INTENT` 只記錄識別資訊。外部動作、終端命令與尚未完成提昇的 Harness² 工作沒有通用的完成證明。請勿看到 `BLOCKED` 就批次重試。發版前的舊記錄也沒有新收據，因此升級必須選在閒置時段。

## 長時間觀測

```sh
node packages/server/dist/cli.js gateway soak --hours 72 --output "$HOME/.local/state/scrapyard-observation/run-01"
```

為每輪使用獨立目錄與單一觀測程序，可由另一個 systemd 使用者服務執行。每分鐘檢查一次，保存 `status.json`、首日快照 `24h.json` 和異常當下的 `incident-*.json`。中斷後使用同一目錄、時長和埠號恢復，保留原始起點與漏測次數。允許 24 至 72 小時。`observing` 仍在收集，完整經過指定時間、樣本充足、沒有觀察到重啟、漏測或失敗才會得到 `passed`，其餘為 `degraded`。數字只代表採樣可見的狀態，短於採樣週期的中斷可能漏掉。沒有執行壓力測試或在正式專案內派送合成任務。

## 可重現的失敗證據

基準 v0.64.1。使用隔離 Git 專案、固定假模型、一個已核准 ACT 和另一個待核准 PLAN。在 Git 成功後、寫入完成事件前強制結束子程序。預期一筆提交且任務完成。原版會重新套用，已有正確提交卻進入 `BLOCKED`。加速租約的測試另揭露同秒、同標籤、同樹的 Shadow Git 提交雜湊相同，導致 SQLite 唯一鍵衝突。每個檢查點的提交訊息現包含獨立 ID。

```sh
npx --no-install vitest run --config packages/server/vitest.config.ts packages/server/tests/gateway.test.ts
```

`gateway.recovery` 在提交與完成事件之間保存 SQLite 快照並重開，檢查下游指引只送一次。`gateway.mismatch` 修改樹與收據，`gateway.uncertain` 重複掃描不明寫入，`gateway.pause` 驗證人工暫停，`gateway.snapshots` 核對相同內容仍能保存兩份。長測的時間邊界由離線模擬驗證，正式觀測另計。

## v0.66.1 的工作樹與目標復原

在 v0.66.0 的隔離工作樹重現兩個獨立步驟。第一步在寫入中斷後留下尚未提交的變更，預期重新開啟資料庫時第二步必須等待。舊版在租約仍有效及過期但效果不明的兩個斷點，都可能讓另一個步驟把先前的修改一起提交。新版在掃描及交易領取時都檢查當前持有者和不確定的寫入，其他會話仍可派工。核對不明寫入後才可明確重試。回歸為 `gateway.ownership` 與 `gateway.independent`。

另一斷點是最後一步已完成，尚未領取第一項後續要求便結束程序。舊版只辨識已建成的待執行節點。新版可恢復已核准、未暫停、未停止且無待處理節點的 ACT 佇列。`gateway.followup` 和 `gateway.cancelled` 分別驗證重啟只取一次和停止後不自行取件。

目標模式使用 SQLite v17。升級前備份，等待已開始的工作結束。舊版開放選項無法推知自選意願，不補造期限。另見[目標的期限、驗證與組裝](long-running.md)。

## v0.75 升級檢查與短中斷

舊閘道仍運作時，先跑[候選版預檢](gateway-preflight.md)。通過後仍需確認無在途工作、核對既有核准與裝置數，完成 SQLite 備份並驗證可讀，才切換服務。預檢只觀察當下，不會保留服務租約。

`gateway soak` 保留每分鐘的完整探測，另以約一秒一次的頻率讀取迴路 `/healthz`。輕量探測只確認 HTTP 存活。模型、排程、就緒、監督和資料庫仍由分鐘探測負責。兩次都成功也可能在中間發生中斷。

| 檔案              | 解讀                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------- |
| `status.json`     | 分鐘總結和當時的 heartbeat。短中斷、觀察缺口、分鐘失敗或重啟都會讓期末結果為 degraded。 |
| `heartbeat.json`  | 最近一次失敗、恢復或觀察缺口的狀態，重啟時接續未結案事件。                              |
| `edge-*.json`     | 每次偵測中斷、恢復和超過三秒未觀察的證據。只保留時間與計數。                            |
| `incident-*.json` | 原有分鐘採樣異常，和輕量探測分開。                                                      |

`lastHealthy` 與 `detected` 夾住中斷起點，`lastUnhealthy` 與 `recovered` 夾住恢復點。未恢復的值保持空白，超過三秒的觀察間隔累計到 `unobservedMs`。間隔不能當作停機秒數。舊觀測檔不會推算未記錄的短中斷。

[一次迴路演練](evidence/gateway-pulse-v0.75.0.json)使用拋棄式 HTTP 服務，回傳 503 共 5,001 毫秒。前後兩次合成分鐘檢查都成功，輕量探測記錄一件中斷，起點後 302 毫秒發現，恢復後 303 毫秒確認。兩端分別有 1,000 和 1,001 毫秒的未確認區間。這是單次測量，不能據此保證每次都在相同時間內發現問題。
