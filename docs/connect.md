# 第一次從 Web 連線至 Scrapyard

## 對話與遠端工作樹

先照下節安裝並連線。使用 Remote SSH 時，請先在相應的遠端視窗確認 Scrapyard 擴充套件已啟用，且擴充套件主機能連到同一個 TLS 入口。

1. **在電腦接續。** 在已配對的 Web 開啟對話，按「VS Code 接續」或「Insiders」。編輯器確認主機、連接埠與對話後才會切換。連結只帶公開 WebSocket 位址及對話 UUID。若瀏覽器和 IDE 使用不同網域，即使指到同一台伺服器也會拒絕。請從編輯器操作連線或直接在 IDE 清單選擇。手機上的連結只能交給該裝置的系統處理，不能喚醒另一台電腦。
2. **要使用 IDE 工具時。** 在對應的受信任工作樹視窗執行 **Scrapyard: Attach Session** 選擇該對話。第一個工作區資料夾必須與伺服器記錄的工作樹路徑相同。只開同一儲存庫的另一個 checkout 仍是檢視對話。從 Web 開啟新對話不註冊本機工具。已在檢視同一對話時，接續只會切回對話。
3. **用手機或另一個 Web 觀察。** 在同一段對話上方查看狀態。一般聊天也能看到 IDE 檢視狀態。Web 自己斷線時，先視為未知，重連後重新確認。

| 狀態                        | 解讀                                                          |
| --------------------------- | ------------------------------------------------------------- |
| IDE 待同步或狀態未知        | 尚未收到目前對話的連線快照，或事件串流已斷線                  |
| IDE 未連接                  | 目前沒有回報這段對話的新版擴充套件                            |
| 本機或遠端 IDE 檢視對話中   | 已附加對話，可依 IDE 授權處理對話。沒有這段對話的本機工具節點 |
| 本機或遠端 IDE 已連接工作樹 | 有節點可路由至此工作樹，個別工具仍須通過政策與必要核准        |

遠端類別取自 VS Code 的 remoteName 是否存在，可能是 SSH、容器或其他遠端環境。數字代表視窗連線數，包含工作樹節點。每段對話同時只把工具送到一個節點。正常離線即更新，網路無聲中斷由 20 秒一次的心跳檢查，通常在 40 秒內移除。這些資訊不能用來判斷人員在座、開啟哪些檔案、終端畫面或 LSP 健康狀況。

![合成工作樹與待核准計畫的手機檢視](images/ide-remote-81.png)

明文 WS 限同機 loopback。外部入口使用 HTTPS 根網址或 WSS 的 `/v1/ws`。誤填 `/orca` 或路徑不符時，請用 Connect 指令修正。舊版未記錄伺服器身分的對話需手動選擇一次。擴充套件的本機修補、程式碼動作與指令各自核准。指令以使用者身分在工作樹內執行，沒有作業系統層級的沙箱。只接受自己已理解且信任的要求。

完成建置後，以 `node --import tsx scripts/orca-ide.mts "$renderer"` 驗收已驗證的獨立 Orca Web 發行目錄。兩個 Chromium 設定檔、拋棄式 Git 與真實 WebSocket 使用模擬的遠端 IDE。截圖只含合成資料，存於忽略的 data/exports。

## 安裝 VS Code 用戶端

1. 在電腦打開管理員提供的 HTTPS 工作區。首次配對頁提供「下載 VS Code 擴充套件」與 [GitHub 專案](https://github.com/u9401066/scrapyard-harness)。也能從相同版本的 [GitHub Release](https://github.com/u9401066/scrapyard-harness/releases) 取得 VSIX。安裝前請比對發布紀錄的 SHA-256。
2. 在 VS Code 1.100 或更新版本，按 Ctrl+Shift+P 或 ⌘⇧P，執行 **Extensions: Install from VSIX…** 並選取檔案。瀏覽器不會自動安裝軟體。
3. 回到網頁按「用 VS Code 連線」或「用 Insiders 連線」。若系統未開啟編輯器，在「安裝與連線」複製網址，執行 **Scrapyard: Connect to Harness** 貼上。核對主機、連接埠和路徑後再按 Enter。Remote SSH 的連線會由擴充套件所在主機發出。
4. 若使用自簽憑證，請先透過另一個可信管道向管理員核對 SHA-256 指紋。編輯器提示時，選取該站的 PEM 公開憑證，核對一致後才繼續。更換憑證時請重新確認。只在可信網址輸入管理員提供的存取權杖。VS Code 依伺服器網址存入 SecretStorage，其他網址不會取得此授權。
5. 回到網頁按「在 VS Code 核准」，核對你自己發起的十位配對碼。安裝時間過長時請按「取得新代碼」。編輯器在另一台電腦時，可執行 **Scrapyard: Approve Web Browser** 手動輸入。手機只需瀏覽器，請已授權的管理員核實身分後協助配對。

配對碼不能用來登入 IDE。這是共用的工作區，請勿把伺服器權杖交給只需要 Web 的人。管理員也可以在使用相同資料目錄的伺服器執行 `node packages/server/dist/cli.js approve-web <code>`。裝置授權、計畫核准與工具核准各自獨立。

## 判斷版本是否一致

在配對頁或對話側欄展開「安裝與連線」，比對 [README 的發行組合](../README.md#目前版本與安裝)。此處顯示網頁建置時搭配的版本。實際執行的 Server 由管理員核對 `/health`，已安裝的版本在執行 Scrapyard 的 VS Code 擴充套件頁面查看。

- 安裝包已換版但編輯器仍顯示舊版時，確認目前是本機或 Remote SSH 視窗。使用相對應的 **Install from VSIX…** 安裝，依提示重新載入。
- 正式入口下載的檔案應與同一 GitHub Release 的 SHA-256 完全相同。若有差異，先檢查 Web 的建置目錄及快取，保留原裝置授權。
- 若瀏覽器顯示憑證尚未生效，請核對主機時間、憑證有效期與站名。只有已設定的外部 Origin 可以配對，請勿停用來源或憑證檢查。

管理員可使用[部署核對指令](../CONTRIBUTING.md#核對已部署的服務與編輯器)逐項確認。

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
