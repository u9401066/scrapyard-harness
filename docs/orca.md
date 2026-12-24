# 在 Orca 對話、審查與執行 Scrapyard 任務

在 Scrapyard fork 選用原生 Agent Chat。上游 Orca Desktop 也能單獨安裝唯讀側欄。沒有 Orca 也可以繼續使用 Web 或 VS Code。這是一項獨立整合，沒有上游背書。

| 維護位置                                                                     | 職責                                     | 本次驗證基準                                                                                              |
| ---------------------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [Orca fork](https://github.com/u9401066/orca/tree/scrapyard)                 | 原生 Scrapyard 提供者與選用的外掛目錄    | 上游 [v1.4.321](https://github.com/stablyai/orca/tree/c1a350d99a4b432f682ab13b661423512e06d585)，保留 MIT |
| [Scrapyard Orca Adapter](https://github.com/u9401066/scrapyard-orca-adapter) | 原生對話 CLI、獨立的唯讀面板與 worker    | ACP CLI v0.2.0，面板 plugin-v0.3.0，Apache-2.0                                                            |
| [Harness](../)                                                               | 配對、任務摘要、原對話、核准、執行和復原 | Server、Client、Protocol v0.85.1                                                                          |

## 這次跟進的上游變更

| 使用者會遇到的狀況                   | 處理方式                                                                                                                                                                                                                               | 如何重現或核對                                                                                              |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 桌面重啟後找不到配對伺服器上的工作區 | [整合分支](https://github.com/u9401066/orca/tree/a4377043a36e8d08deac0377615695fc62938031) 從上游 [回移配對修正](https://github.com/stablyai/orca/commit/4beca46703a791400070b827b53c94d2c7f6ee75)。載入時保留工作區、靜音與側欄篩選。 | 在 fork 執行下方測試。帶主機識別和缺少識別兩例在原版均失敗，修正後整檔 13 例通過。                          |
| 從側欄進入專案或開啟新對話           | [v1.4.321](https://github.com/stablyai/orca/releases/tag/v1.4.321) 的區段顯示與終端分割屬原生工作台。嵌入版沿用 Harness 專案成員、獨立對話及待核准篩選。                                                                               | 檢查兩個瀏覽器的草稿、重連、核准及輕量回退。新版 JS 需重新驗證，兩份授權文件摘要維持不變。                  |
| 用桌面版送出計畫                     | 上游調整了 ACP 文字區塊分隔。保留 Scrapyard 的提交 ID、前置內容來源和指令限制。唯讀面板與對話 CLI 各自安裝。                                                                                                                           | 在 Linux Electron 和隔離的原生 Web 送出合成計畫。重新載入仍使用同一 ID 和工作樹，未核准的 `#run` 會被拒絕。 |

```sh
pnpm test src/main/persistence/loading-store/project-catalog/repo-lifecycle-wsl-moved-chats.test.ts src/main/scrapyard/platform.test.ts src/main/scrapyard/scrapyard-acp-prompt.test.ts src/shared/agent-launch/permissions/agent-chat-permission-support.test.ts --maxWorkers=2
```

原生 Desktop 在隔離測試中仍嘗試查詢其他 CLI 版本，也會開啟本機 shell。正式 Web 只部署獨立 renderer，瀏覽器沒有這些權限。原生 Runtime 限隔離環境，跨裝置接管、重啟後的工作階段歸屬及二進位通道仍需分別驗證。工作區設定的保存測試無法證明這些授權流程。

## 專案與獨立對話

Harness v0.85.1 與獨立 Orca Web 1.1.1 使用已配對的 Web 工作台。`/orca` 及 `/workspaces` 保持相同對話 ID。

| 使用情境             | 操作                                      | 結果                                                             |
| -------------------- | ----------------------------------------- | ---------------------------------------------------------------- |
| 專案跨多個儲存庫     | 展開專案名，點其中一列                    | 開啟原對話，下方顯示所屬庫。只讀參考庫不會自動建對話             |
| 要管理成員或開始規劃 | 點專案右側箭頭                            | 直接打開該專案。空專案也能開啟                                   |
| 先聊天或只綁定一個庫 | 在獨立對話中續聊                          | 明確轉為專案之後，才依工作成員關聯移入該專案                     |
| 找不到目前對話       | 點搜尋框下的定位圖示                      | 主工作台清除遮住它的搜尋和篩選、展開所在專案、將焦點移回目前對話 |
| 有很多工作同時進行   | 改為依最近更新、切換待核准或封存          | 依時間跨專案查看。待核准包含仍需處理的封存對話                   |
| 標題太長             | 拖曳側欄邊界，或用 Tab 選中邊界後按左右鍵 | 調整桌面工作台的閱讀寬度。雙擊恢復預設                           |

在主工作台的文字輸入區外按 `/` 搜尋。搜尋專案名稱或成員庫會呈現該組，清除後恢復原來的折疊狀態。手機選單底部可展開安裝、GitHub 和主題工具。輕量版仍可搜尋或切換分組。

資料由 `GET /v1/workspace/projects/navigation` 提供專案識別碼、名稱、成員庫 ID 和已連結對話 ID。收取變更或斷線恢復時重新讀取。載入中和失敗時維持未分組清單，避免猜測對話歸屬。沒有新增模型、命令、檔案、核准或授權能力。

參考 [Orca 的多庫工作區](https://orca.dev/docs/model/multi-repo-projects)和 [Antigravity 的獨立對話與分組](https://antigravity.google/blog/google-io-2026-feature-deep-dive/)。本版自行實作導覽，沒有引入額外上游程式。原生桌面、ACP 與手機原生程式分開發行。

## v0.66.0 的輸入路徑

以下核對 [Scrapyard 原生提供者](https://github.com/u9401066/orca/commit/82302b8af369fb49c6b6ac17135d4ad7f0e500dd)、ACP CLI v0.2.0、Orca Web v1.0.1 與 Harness。本節保留當時的驗證基準。

| 入口                | Client 交給 Server 的內容                            | 防重與權限                                                          |
| ------------------- | ---------------------------------------------------- | ------------------------------------------------------------------- |
| Orca Web 和輕量 Web | 當輪訊息、附件和訊息 ID                              | Server 從同一對話組裝歷史。重試回放已完成結果。配對與工具核准分開   |
| Desktop 唯讀面板    | 任務摘要查詢與對話連結                               | 沒有提交模型訊息或執行工具的權限                                    |
| 原生 Scrapyard Chat | 由獨立 CLI 轉送 ACP 文字、提交 ID 及可確認的前置區塊 | CHAT 授權綁定裝置與工作區，專案由主機指定。重載只回放，執行仍需核准 |
| VS Code             | 以對話及訊息 ID 經 WebSocket 送出指示與側聊          | 共用 Harness 的歷史、技能來源和[輸入精煉](input-refinement.md)      |
| 其他原生提供者      | 依各自的代理協定                                     | 本次不改動其載入器，也沒有把請求送往其他代理                        |

### ACP 提交契約

- `session/prompt` 的 `params._meta.clientMessageId` 為 1 至 128 個 ASCII 字元，開頭為英數，其餘可含 `. _ : -`。同一裝置、工作階段與 ID 重送同文時回放已完成答案。正在處理、取消、失敗或同 ID 異文時明確拒絕，JSON-RPC 的 request ID 不作跨連線識別。
- `prompt[i]._meta.scrapyardContext` 含 `kind` 和 `sourceId`。可用類型有 `handoff`、`skill`、`catchUp`、`mention`、`instruction`、`automation`。同輪同來源的相同區塊展開一次，衝突拒絕。背景不得單獨發送或與命令混送。Orca 目前只標記能確定分界的 `handoff`，不同區塊位置保留不同來源。
- 舊桌面與未提供 ID 的互動式終端仍可使用，無法跨重連判斷同文是否重送。`#project`、`#run`、`#status` 要分開輸入。新送出端須建置更新後的 fork，Harness 發版不會更新桌面二進位檔。
- [Orca #52785](https://github.com/stablyai/orca/issues/52785) 討論同步副本，[#68709](https://github.com/stablyai/orca/issues/68709) 討論常駐描述成本。Harness 只搜尋已安裝及專案直屬目錄，同名以專案優先。不同名稱可能有不同語義，沒有按相似度刪除別名。

## 瀏覽器工作台

安裝 [Orca Web 1.1.1](https://github.com/u9401066/orca/releases/tag/scrapyard-web-v1.1.1) 後，從 Web 首頁開啟工作台。新瀏覽器照原方式核對配對碼。已配對的瀏覽器沿用裝置授權。桌面 ACP 和唯讀面板各自使用獨立的授權。

| 入口                            | 何時使用                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------- |
| `/`                             | 安裝且通過驗證時進入 Orca。未安裝或驗證失敗時，以輕量版開啟。VS Code 從這裡交接對話、配方與流程。 |
| `/orca?session=…&view=workflow` | 開指定對話的流程。配對時只保留合法對話 ID 和允許的檢視，不會從連結執行動作。                      |
| `/workspaces`                   | 保留 Hugging Face Chat UI 導覽。從工作區選單切回 Orca。舊書籤和獨立唯讀面板的連結仍有效。         |
| `/orca/licenses.txt`            | 檢視 Lovecast MIT 授權、依賴及樣式表聲明。                                                        |

### 用同一段對話完成工作

1. 在「新對話」討論需求，確認方向後選「轉為專案」。選擇既有專案、現有庫或新建儲存庫。主機在確認後建立隔離工作樹。多庫交付與環境設定在「專案管理」。
2. 先在「Agent 組裝圖」檢視角色與啟用條件，再送出專案目標。「工作流程」可在派工前補充指引。核准只對目前計畫版本有效，工具另行決定。
3. 到「任務看板」的「執行控制」開始執行。步驟全數完成後可直接查看 checkpoint 變更及驗證。步驟完成不會自動合併或推送。
4. 手機開同一網址，第一次獨立配對。展開側欄，用「待核准」查看包含已封存對話在內的待決事項。桌面核准後清單透過 SSE 更新。切換輕量聊天時保留輸入區和草稿，跨裝置傳遞草稿仍需明確使用「跨裝置草稿」。

![同一個工作台中的對話、計畫核准與預排指引](images/orca-web-61.png)

| 手機核對待決對話                                        | 重新載入同一工作樹的差異                                  |
| ------------------------------------------------------- | --------------------------------------------------------- |
| ![含已封存對話的待核准篩選](images/orca-pending-61.png) | ![手機檢視隔離工作樹的單行變更](images/orca-phone-61.png) |

### 安裝、驗證與回退

在 Harness checkout 建置後，下載三個檔案到新建的外部目錄。也可以從 [fork 的固定版本](https://github.com/u9401066/orca/blob/a4377043a36e8d08deac0377615695fc62938031/SCRAPYARD.md) 建置，版本或位元組不符時先檢查來源與鎖檔。

```sh
npm ci
npm run build
renderer="$(mktemp -d)"
gh release download scrapyard-web-v1.1.1 --repo u9401066/orca --dir "$renderer"
npm run orca:web -- "$renderer"
npm run test:orca:web -- "$renderer" --screenshots
SCRAPYARD_ORCA_WEB_DIR="$renderer" npm run start:web
```

正式部署可在獨立發行目錄執行下列步驟。將 `release_dir` 指向已建置的發行目錄，目標子目錄必須尚未存在。Web 程序的工作目錄為該版 `apps/chat-ui`。自訂位置則設絕對路徑。啟動後快取通過 SHA-256 檢查的內容，換版時重啟 Web。

```sh
npm run orca:web -- "$renderer" "$release_dir/apps/chat-ui/orca-web"
npm run release:verify -- --runtime="$release_dir" --orca="$release_dir/apps/chat-ui/orca-web"
```

需要回退時可直接開 `/workspaces`，或將 Web 設為 `SCRAPYARD_ORCA_WEB_DIR=off` 並重啟。無須刪除 SQLite 或重新核准。手動更新 fork 時一起審查版本、模組、兩份授權摘要、NOTICE、來源清單與瀏覽器驗收。

### 執行與信任範圍

Orca fork 另行發行 React 工作台。Harness Web 保留同一個 ChatLayout、ChatWindow、輸入框與專案面板。Shadow DOM 隔開樣式，同源程式仍需完整信任。工作台只接收標題、識別碼、進度、待決數量和顯示狀態。Web 依現有 HttpOnly cookie 取得 Harness 資料。沒有把 Server token、原始工具參數或對話全文放進工作台狀態。

工作樹終端使用 Smart Terminal。手動選擇 Node 版本或檢查根目錄，僅回傳版本、耗時、一般檔案與目錄數及限定的設定檔名稱。略過隱藏項目和符號連結。僅限已核准、計畫版本相符、未暫停及未封存的遠端工作樹。一般瀏覽器不能傳入指令、參數、路徑或開啟 PTY。診斷串流由使用者展開，僅顯示事件種類和終端活動摘要。

### 實測與已知差異

`test:orca:web` 啟動臨時 Git 庫、SQLite、固定回覆的本機模型、實際 Harness 與已建置的 Web。兩個 Chromium 設定檔分別以 1440 × 900 和 390 × 844 配對。驗收包含聊天轉專案、組裝圖、計畫核准、跨端待決更新、環境檢查、工作樹實際修改、手機重載後的 diff 及雙向切換保留草稿。啟用截圖時僅將合成畫面寫入忽略的 `data/orca-browser/`。這些離線測試檢驗整合與隔離。另以 [Luna low 實測三輪](orca-luna.md)核對實際修改範圍、測試結果與請求用量。未驗證實機手機、Safari、跨網路喚醒或原生 Desktop 工作分頁同步。

## 原生 Agent Chat

使用 Node.js 24 和 [Scrapyard Desktop 分支](https://github.com/u9401066/orca/blob/scrapyard/SCRAPYARD.md)。CLI 在啟動 Orca 的主機執行。下方網址假設 Harness 和桌面同機。若入口只提供 Web 和 IDE，請保留限制，以 SSH 轉送 API 並改用轉送埠。不要將未驗證的 Server 公開。

```sh
npm install --global --ignore-scripts https://github.com/u9401066/scrapyard-orca-adapter/releases/download/v0.2.0/scrapyard-orca-adapter-0.2.0.tgz
scrapyard-orca --version
scrapyard-orca login http://127.0.0.1:8080
```

1. 在可信任的 Harness 主機核對自己發起的配對，五分鐘內執行 `scrapyard approve-acp CHAT-XXXXXXXXXX`。預設只能聊天。要使用專案，配對時改執行 `scrapyard approve-acp CHAT-XXXXXXXXXX --repo demo`，將 demo 換成已登錄的庫 ID。主機指令必須指向同一個資料庫和儲存庫根目錄，可明確給定 `--database` 與 `--root`。
2. 執行 `scrapyard-orca status`。啟動 fork 前確定它能在 PATH 找到 CLI。在新 Agent Chat 選 **Scrapyard**。直接輸入文字先聊天，這時不會建工作樹。
3. 送出 `#project 目標`，伺服器將已授權的庫連到原對話，建立隔離工作樹，提出計畫。在 PLAN 再輸入目標會重新規劃。可用 `#status` 查詢狀態與 Harness 對話 ID。
4. 在獨立配對的 Web 或 VS Code 核對當前計畫。核准後，若還有待執行的步驟，回到對話送出 `#run`。工具核准仍由可信端處理。所有步驟完成會顯示 `STEPS_DONE`，不會自動合併或推送。
5. 使用同一裝置與工作區重開，讀取原訊息和計畫。中斷連線讓伺服器繼續保管工作。明確取消只針對該連線正在進行的回合。以 `scrapyard-orca logout` 解除授權，或保留原代碼在主機執行 `scrapyard revoke-acp CHAT-XXXXXXXXXX`。撤銷後不再收發資料，已派工的工作須另行取消。

### 權限與傳輸

CLI 在 `~/.scrapyard-orca/chat.json` 保存 30 天且不滑動續期的獨立憑證。Unix 目錄為 0700，檔案為 0600。可用絕對路徑 `SCRAPYARD_ORCA_HOME` 隔離測試資料。保護好本機帳號。SQLite schema 15 新增 acp_devices，只保存證明及憑證的雜湊。原有 Web 和 VIEW 授權不變。

桌面與 CLI 間使用 [ACP v1](https://agentclientprotocol.com/protocol/v1/session-setup) 的文字子集。CLI 用 `POST /v1/acp/pair` 與 `POST /v1/acp/redeem` 完成配對，在 `/v1/acp` WebSocket 首個訊框驗證，撤銷用 `DELETE /v1/acp/device`。裝置無權讀取其他對話、指定伺服器路徑、注入 MCP、呼叫一般 API 或自行核准。桌面 cwd 只是區隔對話的名稱空間，不會同步本機檔案。對話仍由 Harness 管理，桌面頁籤有自己的識別碼，跨端核對時以 Harness ID 為準。

## 選用的唯讀面板

1. 在已信任的 Orca Desktop 開啟 Settings → Plugins，以 Git 來源安裝。也可在已連線桌面的 Orca CLI 執行下方命令。核對發行者及版本。這個外掛會執行有本機 OS 帳號權限的 Node worker，要求使用自己的加密儲存區。只有在信任程式碼時才核准安裝。
2. 開啟 Scrapyard 側欄。填入可從桌面連線的 Harness API 與 Web 兩個 origin，如 `https://api.example.com` 和 `https://chat.example.com`。不可加入路徑、帳密、參數或片段。純 HTTP 僅支援本機 loopback。不要直接公開未設驗證的 Server。
3. 按「取得配對碼」。在已連上同一 Harness 的可信任 VS Code 視窗，執行 `Scrapyard: Approve Web Browser`，輸入完整的 `VIEW-` 配對碼，核對權限後確認。也可在 Harness 主機以同一資料庫執行 `scrapyard approve-observer VIEW-XXXXXXXXXX`。只能核准自己發起的配對。
4. 五分鐘內回 Orca 按「確認配對」。可手動重新整理、切換「全部／待處理」和解除配對。點任務由系統瀏覽器開啟指定 Web 的原對話。瀏覽器須獨立登入或配對。請在可信任的 Web 或 IDE 核准計畫與工具。
5. 選「解除配對」會立即撤銷這份授權。離線時需重連後再試。授權自簽發起 24 小時到期，不滑動續期。系統無安全鑰匙圈時只存在 worker 記憶體，worker 重啟後須重配。

```sh
orca plugin install u9401066/scrapyard-orca-adapter@plugin-v0.3.0
```

## 面板的資料與權限

- 配對使用 `POST /v1/observer/pair` 和 `POST /v1/observer/redeem`。配對角色由伺服器在發碼時固定，無法用瀏覽器兌換流程換取較高權限。SQLite 沿用既有雜湊與期限欄位。
- `GET /v1/observer/tasks` 按任務中心的優先順序提供最多 100 筆未封存專案對話和剩餘數量。所有專案都可見，欄位限對話 ID、儲存庫末段名稱、狀態、決策數、已完成與總步數、更新時間。不回傳標題、提示、檔案或工具輸出。未綁定專案的純聊天不會列入。
- 授權只可讀上述摘要及 `DELETE /v1/observer/device` 自行撤銷。忽略或拒絕越權呼叫，原 Web 裝置不會取得這份專用授權。外掛使用 `@scrapyard/client/observer`，開啟連結只攜帶 `session`，沒有 token。
- 唯讀範圍由 Harness 伺服器驗證。Orca trusted worker 本身具本機使用者權限，裝在擁有管理員金鑰的主機上不構成隔離。工作站與主機應分開管理。

## 已測範圍與缺口

在隔離的 Linux 桌面編譯上游 CLI 與 Electron，載入外掛、用臨時 Git 庫和 SQLite 配對、篩選任務及核對同一個對話 ID。原生桌面另有 [Luna low 實驗與重跑步驟](orca-luna.md)。伺服器回歸可用以下命令重跑。

```sh
npm run build:core
npx --no-install vitest run --config packages/server/vitest.config.ts packages/server/tests/observer.test.ts packages/server/tests/acp.test.ts packages/server/tests/hardening-regressions.test.ts
```

此版本的純 `orca serve` 在實測中未提供外掛服務。尚未驗證 Orca Mobile、Windows、macOS、跨裝置換發或本機系統鑰匙圈。原生對話不接收附件。唯讀面板不能啟動工作。原有工作樹與對話一律由 Harness 管理。

## v0.63 起只使用本機模型評估

使用已核准的本機推論網址與模型名設定 `EVAL_BASE` 和 `EVAL_MODEL`。前者路徑須為 `/v1`。執行 `npm run eval:orca -- --local`，或用 `npm run eval:orca -- --local --web "$renderer"` 測已建置的呈現器。已移除委派託管 Agent 的 CLI。平常用 `npm run test:orca:web -- "$renderer"` 跑合成回覆的瀏覽器流程。詳見[連線限制](local-inference.md)。

## Orca 與 VS Code 的連線邊界

正式部署使用同一個 HTTPS 主機，按路徑分流。Web 進入掛載 Orca 工作台的 Harness Web，VS Code 在擴充套件主機內載入 Scrapyard Client，直接連接 Harness 的 WebSocket。即使 Web 程序離線，正常的 WSS 路由仍可獨立服務 IDE。兩者共用入口代理及 Harness，這兩個服務的中斷仍會影響雙方。

```mermaid
flowchart LR
  Phone[手機 / 桌面瀏覽器] <-->|HTTPS + SSE| Web[Harness Web 與 Orca 導覽]
  Web <--> H[Harness Server]
  IDE[VS Code 內的 Scrapyard Client] <-->|WSS /v1/ws| H
  Desk[Orca 桌面原生聊天] <-->|ACP| Adapter[獨立 Scrapyard Client]
  Adapter <--> H
  H --> Policy[組裝、核准、工具與模型路由]
```

Orca Desktop 的 Open In 可以打開編輯器，聊天交接則使用 [已配對 Web 與 IDE 的對話連結](connect.md#對話與遠端工作樹)。獨立桌面外掛採 VIEW 授權，原生聊天另用 CHAT。原生 Orca 的分頁 ID、ACP 的原生會話 ID 和 Harness 的對話 ID 有不同用途。只有 provider 傳回的 Harness 對話 ID 可用來接續。使用相同 Repo 無法取得其他裝置的 CHAT 授權。

在 [IDE 節點中心](dispatch.md) 可跨對話查看與篩選連線。回到原對話才能執行診斷與同步。IDE 檢視角色只描述是否註冊本機工具。IDE 使用者仍依自己的授權發訊息或決策。已配對 Web 可查看連線數、遠端類別及[當次工作樹節點](connect.md#多個工作樹節點)的工具、語言線索、心跳延遲、進行中操作與最近結果。可選擇診斷或同步目標，診斷只回傳統計。獨立桌面 VIEW 授權無法派工。連線摘要不包含機器身分、路徑、文件、主機名稱、命令或憑證。訊息、計畫與工具事件依既有契約獨立同步。
