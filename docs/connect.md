# 第一次從 Web 連線至 Scrapyard

## 安裝 VS Code 用戶端

1. 在電腦打開管理員提供的 HTTPS 工作區。首次配對頁提供「下載 VS Code 擴充套件」與 [GitHub 專案](https://github.com/u9401066/scrapyard-harness)。也能從相同版本的 [GitHub Release](https://github.com/u9401066/scrapyard-harness/releases) 取得 VSIX。安裝前請比對發布紀錄的 SHA-256。
2. 在 VS Code 1.100 或更新版本，按 Ctrl+Shift+P 或 ⌘⇧P，執行 **Extensions: Install from VSIX…** 並選取檔案。瀏覽器不會自動安裝軟體。
3. 回到網頁按「用 VS Code 連線」或「用 Insiders 連線」。若系統未開啟編輯器，在「安裝與連線」複製網址，執行 **Scrapyard: Connect to Harness** 貼上。核對主機、連接埠和路徑後再按 Enter。Remote SSH 的連線會由擴充套件所在主機發出。
4. 若使用自簽憑證，請先透過另一個可信管道向管理員核對 SHA-256 指紋。編輯器提示時，選取該站的 PEM 公開憑證，核對一致後才繼續。更換憑證時請重新確認。只在可信網址輸入管理員提供的存取權杖。VS Code 依伺服器網址存入 SecretStorage，其他網址不會取得此授權。
5. 回到網頁按「在 VS Code 核准」，核對你自己發起的十位配對碼。安裝時間過長時請按「取得新代碼」。編輯器在另一台電腦時，可執行 **Scrapyard: Approve Web Browser** 手動輸入。手機只需瀏覽器，請已授權的管理員核實身分後協助配對。

配對碼不能用來登入 IDE。這是共用的工作區，請勿把伺服器權杖交給只需要 Web 的人。管理員也可以在使用相同資料目錄的伺服器執行 `node packages/server/dist/cli.js approve-web <code>`。裝置授權、計畫核准與工具核准各自獨立。

## 發布同一個 HTTPS 與 WSS 入口

| 執行位置 | 範例                                              | 用途                                                                         |
| -------- | ------------------------------------------------- | ---------------------------------------------------------------------------- |
| Web 程序 | `ORIGIN=https://work.example:3080`                | 必須和瀏覽器實際的協定、主機、連接埠一致                                     |
| Web 程序 | `SCRAPYARD_IDE_URL=wss://work.example:3080/v1/ws` | 公開給配對頁的網址。只允許 WSS 或本機 WS，禁止夾帶憑證                       |
| Web 程序 | `SCRAPYARD_URL=http://127.0.0.1:8080`             | 供同機 Web adapter 連至內部 API                                              |
| 反向代理 | `/v1/ws`                                          | 僅允許已驗證 Bearer 的 WebSocket 升級，拒絕瀏覽器 Origin 和其餘原始 API 路徑 |
| Harness  | `SCRAPYARD_WEB_URL=https://work.example:3080`     | IDE 開啟工作區的預設網址，使用者可手動覆寫                                   |

僅轉送 TLS 入口。用允許清單驗證 Host，丟棄用戶端提供的轉址標頭。若同時支援內網與轉址後的兩個網址，讓代理依明確 Host 路由到兩個 loopback Web 程序，各自設定對應的 `ORIGIN` 與 `SCRAPYARD_IDE_URL`，共用相同 Harness。兩個網址的瀏覽器 cookie 各自獨立。公開部署優先採用受信任的 TLS 憑證。

Web 預設連到目前 Harness tag 對應的 VSIX。若要在內網下載，先執行 `npm run package:vsix`，將已驗證的同版 VSIX 放進部署副本的 `apps/chat-ui/static/downloads/`，再執行 `npm run build:web`。需要提供公開憑證時，只加入單一 PEM 公開憑證 `scrapyard-https.crt`。該目錄可匿名讀取，禁止放入私鑰、組合憑證檔、資料庫或設定檔。

## 配對頁出現 403

實測轉址後的 GET 成功，但輪詢 POST 回傳 `Cross-site POST form submissions are forbidden`。原因是 Web 程序只設定了內網的 Origin。修正後，在兩個入口分別以全新瀏覽器開啟 `/workspaces`，核對自動送出的 `POST /workspaces/pair` 回傳 200 和 pending。以其他來源重送應回 403。未授權的 WSS 應回 401。請保留 SvelteKit 的跨站防護，勿改寫 Origin 猜測使用者身分。
