# 在 Orca 對話、審查與執行 Scrapyard 任務

在 Scrapyard fork 選用原生 Agent Chat。上游 Orca Desktop 也能單獨安裝唯讀側欄。沒有 Orca 也可以繼續使用 Web 或 VS Code。這是一項獨立整合，沒有上游背書。

| 維護位置                                                                     | 職責                                     | 本次驗證基準                                                                                              |
| ---------------------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [Orca fork](https://github.com/u9401066/orca/tree/scrapyard)                 | 原生 Scrapyard 提供者與選用的外掛目錄    | 上游 [v1.4.316](https://github.com/stablyai/orca/tree/2c4d6387ff75d332e5c5189f6b1e575cd877dfef)，保留 MIT |
| [Scrapyard Orca Adapter](https://github.com/u9401066/scrapyard-orca-adapter) | 原生對話 CLI、獨立的唯讀面板與 worker    | v0.2.0，Apache-2.0                                                                                        |
| [Harness](../)                                                               | 配對、任務摘要、原對話、核准、執行和復原 | Server、Client、Protocol v0.60.0                                                                          |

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
orca plugin install u9401066/scrapyard-orca-adapter@v0.2.0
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
