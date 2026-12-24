# 模型與 DSH 的網路界線

v0.63.0 起，Harness Server 執行 Agent。對話、計畫、操作、側問與背景摘要可使用管理者指定的內網推論服務。Scrapyard 沒有委派外部 Agent 的模型路由。DSH 是本機工具派送層。`reasoning.critique` 用本機規則，已移除 SystemOne 顧問與實驗用的託管 Agent CLI 轉接器。

## 啟動與容量預檢

`node packages/server/dist/cli.js gateway capacity` 使用目前程序的模型設定，依序列出預設服務及各條路由的數字。只向管理員指定的本機或私網來源讀取模型目錄，不送工作內容。其他來源的路由不繼承預設服務的憑證。身分不符、虛擬模型混入或讀取失敗時回報 `unavailable` 並以非零狀態結束。對無法取得視窗的已驗證模型顯示 `configured`。

服務啟動時也會查一次，既有客戶端在模型離線時仍能連回伺服器。容量預檢不會取代每次推論前的模型身分檢查。模型熱更換後重新預檢並重啟服務才能採用新的視窗。離線案例為 `model.capacity`、`router.scope`。

## 升級前先核對

1. 推論服務、模型路由、分詞與 llama slot 位址使用 HTTP(S) 的迴路、RFC 1918 私有 IPv4 或 IPv6 ULA。可用 `localhost` 或容器名稱 `llama-server`，連線時檢查實際解析位址。其他網域、公網、URL 內帳密、查詢字串、片段及重新導向都拒絕。另一路由切換來源時不繼承預設金鑰。
2. 停用舊設定 `SCRAPYARD_REASONING_CRITIC_URL`、`SCRAPYARD_REASONING_CRITIC_MODEL`、`SCRAPYARD_REASONING_CHECKS_JSON`。若仍有值，啟動會報錯。使用者外掛改為明確指定 `SCRAPYARD_USER_PLUGIN_DIR` 才載入。先核對目錄及每個服務的行為。
3. 在 Server 的執行帳號及相同容器內確認 Linux 有 util-linux，並執行 `/usr/bin/unshare --user --map-current-user --net -- true`。若主機政策禁止，受保護的本機命令會失敗。請使用支援非特權命名空間的執行環境。勿使用特權容器或關閉安全機制來讓測試過關。
4. 以合成對話驗證 [思考強度與預留](context-compaction.md)，再接入資料。若使用需要網路的語言伺服器、工具或安裝指令，先在受管理的建置環境備妥依賴。

| 入口                                        | 正常行為                                                      | 拒絕或限制                                            |
| ------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------- |
| 模型、分詞、slot、摘要、評估                | [同一個直接連線介面](../packages/server/src/local-network.ts) | 連線前驗證，不跟隨重新導向，不採用環境 proxy          |
| DSH 的 MCP 探索與呼叫                       | 官方 SDK，HTTP 僅能連到宣告的迴路來源                         | 禁用其他內網和跨來源連線，失敗不改送 IDE              |
| 終端、工作樹命令、hook、stdio MCP、外部 LSP | 精簡繼承環境，在獨立網路命名空間啟動                          | 子程序不能連到主機 TCP 迴路或網際網路，隔離失敗就停止 |
| Web 工作台                                  | 使用自身來源，保留本機附件                                    | 阻擋 Markdown 遠端媒體、自動 Hub 搜尋和託管工作流     |
| 專案與 IDE                                  | GitHub 連線、匯出與 PR 依原有授權，IDE 原生操作依裝置權限     | 與 DSH 的本機推論分開。授權對話不等於允許推送程式碼   |

## 還需要部署端處理什麼

私有 IP 表示網路位置，無法證明服務實際由誰營運。模型服務或已啟用的迴路 MCP 可以自行轉送。網路命名空間也不會隔離檔案系統或檔案路徑型 Unix socket。避免掛入主機管理 socket、憑證目錄和不受信任的程式。請使用專用帳號，僅開放核准的推論位址，並在模型主機、MCP、IDE 及容器分別設出站防火牆與稽核。依賴下載、使用者開啟外部連結和經授權的 GitHub 操作仍可能使用網路。

`privacy.local`、`privacy.redirect`、`privacy.key`、`privacy.model`、`privacy.critique`、`privacy.tools` 與 `privacy.media` 使用合成資料測試拒絕、重送、金鑰範圍、規則評議、子程序隔離及前端渲染。它們涵蓋指定路徑，無法回推過往流量，也不能認證整台主機離線。

## 工作進度與交付

`improvement-feed.test.ts` 用離線資料檢查瀏覽器與 IDE 可見的欄位。工作者路徑由本機管理者設定，前端不接觸原始指令、模型回覆或工具參數。`delivery-repair.test.ts` 在工作樹內用語言服務檢查單一具名匯入，保留停用、拒絕和範圍邊界。`eval:rename -- --tool-quality` 只接受經核准的私網或本機模型，在日常 hook 之外手動執行。詳見[實測](tool-quality.md)。

## 角色路由與識別碼

在服務端用 `SCRAPYARD_MODEL_ROUTES_JSON` 設定 `verifier` 的私有原生推論位址及精確模型 ID。若模型清單回傳絕對路徑，仍須原樣傳給該服務，截短後會被模型身分核對拒絕。執行紀錄以 `(private)` 遮蔽完整的絕對路徑與檔名，保留一般的組織與模型名稱。已保存紀錄不改寫。編輯器工具分派獨立於模型角色設定。

## 原生推論與路由器

Server、嵌入式呼叫、背景工作者與一般評測在每次 `/chat/completions` 或 `/responses` 請求前，先向同一服務和路徑前綴查詢 `/models`。只沿用該次授權，不捎帶對話、工具、其他自訂標頭或工作區資訊。清單須在 5 秒內取得且不超過 256 KiB，所有模型 ID 必須唯一，目標須精確命中一筆。清單含虛擬 `agent` 或標為 `llama-mcp-router` 的項目時停止。預設、角色與摘要複核的設定均拒絕 `agent`。Gateway 的就緒檢查使用相同清單規則。

| 用途           | 接線方式                        | 可送資料與限制                                                                                                |
| -------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 服務與一般評測 | 經核准、只列模型的原生入口      | 安裝前另驗一般和串流的原生工具及用量（`--probe-tools`）。正式 Server 不添加路由前綴或額外工具，無路由器備援。 |
| 路由器診斷     | 維護者明確選用 `--probe-router` | 只向宣告路由器的核准內網服務傳固定合成資料。沒有檔案、實際工具執行、工作區或排行。                            |
| 本機 MCP       | 獨立 SDK 和迴路來源             | 沿用原本工具權限，無模型轉接。                                                                                |

獨立工作者從 `packages/server/dist/local-network.js` 匯入 `nativeInferenceFetch(input, init, send?)`。傳入已核准的完整模型網址、明確的 POST，以及含原生模型 ID 的 JSON 字串。模組會先查詢目錄。若有攔截記帳需求，請將原始傳輸函式作為第三個參數傳入，保留直接連線、取消訊號與禁止轉址設定。目錄 GET 不計入推論次數。既有 `localFetch(input, init, mcpOrigin?, send?)` 在推論路徑同樣自動檢查。MCP 來源參數僅供原有迴路 SDK 使用。

| 失敗階段      | 能確定的事                                                                  |
| ------------- | --------------------------------------------------------------------------- |
| `before-send` | `InferenceBoundaryError` 攔下無效的請求或異常模型目錄。對話未送出           |
| `after-send`  | 已送出推論請求，收到代理標記或重新導向時拒收並取消回應                      |
| `unconfirmed` | `InferenceDeliveryError` 表示送出時連線中斷或無法確認是否抵達，保留未知狀態 |

這三類失敗都不自動重送或改投其他服務。清單和標頭均屬服務端自報，不能排除隱藏轉送或清單查詢後的路由變更。部署端仍須限制出站網路。另見[切換前預檢](gateway-preflight.md)、[合成探測與限制](agent-arena.md)、[三條原生路徑的測試](../packages/server/tests/native-transport.test.ts)及[路由器回歸](../packages/server/tests/inference-route.test.ts)。
