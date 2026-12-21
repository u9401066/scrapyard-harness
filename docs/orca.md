# 在 Orca 查看 Scrapyard 任務

已經使用 Orca Desktop 的人可直接裝 adapter。沒有 Orca 也可以繼續使用 Web 或 VS Code。這是一項獨立整合，沒有上游背書。

| 維護位置                                                                     | 職責                                             | 本次驗證基準                                                                                              |
| ---------------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| [Orca fork](https://github.com/u9401066/orca)                                | 桌面宿主與上游同步，在獨立分支記錄已驗證的組合   | 上游 [v1.4.316](https://github.com/stablyai/orca/tree/2c4d6387ff75d332e5c5189f6b1e575cd877dfef)，保留 MIT |
| [Scrapyard Orca Adapter](https://github.com/u9401066/scrapyard-orca-adapter) | 原生側欄中的 HTML 面板、Node worker 與系統鑰匙圈 | v0.1.0，Apache-2.0                                                                                        |
| [Harness](../)                                                               | 配對、任務摘要、原對話、核准、執行和復原         | Server、Client、Protocol v0.59.0                                                                          |

## 安裝與配對

1. 在已信任的 Orca Desktop 開啟 Settings → Plugins，以 Git 來源安裝。也可在已連線桌面的 Orca CLI 執行下方命令。核對發行者及版本。這個外掛會執行有本機 OS 帳號權限的 Node worker，要求使用自己的加密儲存區。只有在信任程式碼時才核准安裝。
2. 開啟 Scrapyard 側欄。填入可從桌面連線的 Harness API 與 Web 兩個 origin，如 `https://api.example.com` 和 `https://chat.example.com`。不可加入路徑、帳密、參數或片段。純 HTTP 僅支援本機 loopback。不要直接公開未設驗證的 Server。
3. 按「取得配對碼」。在已連上同一 Harness 的可信任 VS Code 視窗，執行 `Scrapyard: Approve Web Browser`，輸入完整的 `VIEW-` 配對碼，核對權限後確認。也可在 Harness 主機以同一資料庫執行 `scrapyard approve-observer VIEW-XXXXXXXXXX`。只能核准自己發起的配對。
4. 五分鐘內回 Orca 按「確認配對」。可手動重新整理、切換「全部／待處理」和解除配對。點任務由系統瀏覽器開啟指定 Web 的原對話。瀏覽器須獨立登入或配對。請在可信任的 Web 或 IDE 核准計畫與工具。
5. 選「解除配對」會立即撤銷這份授權。離線時需重連後再試。授權自簽發起 24 小時到期，不滑動續期。系統無安全鑰匙圈時只存在 worker 記憶體，worker 重啟後須重配。

```sh
orca plugin install u9401066/scrapyard-orca-adapter@v0.1.0
```

## 資料與權限

- 配對使用 `POST /v1/observer/pair` 和 `POST /v1/observer/redeem`。配對角色由伺服器在發碼時固定，無法用瀏覽器兌換流程換取較高權限。SQLite 沿用既有雜湊與期限欄位。
- `GET /v1/observer/tasks` 按任務中心的優先順序提供最多 100 筆未封存專案對話和剩餘數量。所有專案都可見，欄位限對話 ID、儲存庫末段名稱、狀態、決策數、已完成與總步數、更新時間。不回傳標題、提示、檔案或工具輸出。未綁定專案的純聊天不會列入。
- 授權只可讀上述摘要及 `DELETE /v1/observer/device` 自行撤銷。忽略或拒絕越權呼叫，原 Web 裝置不會取得這份專用授權。外掛使用 `@scrapyard/client/observer`，開啟連結只攜帶 `session`，沒有 token。
- 唯讀範圍由 Harness 伺服器驗證。Orca trusted worker 本身具本機使用者權限，裝在擁有管理員金鑰的主機上不構成隔離。工作站與主機應分開管理。

## 已測範圍與缺口

在隔離的 Linux 桌面編譯上游 CLI 與 Electron，載入外掛、用臨時 Git 庫和 SQLite 配對、篩選任務及核對同一個對話 ID。合成模型不衡量編碼成效。伺服器回歸可用以下命令重跑。

```sh
npm run build:core
npx --no-install vitest run --config packages/server/vitest.config.ts packages/server/tests/observer.test.ts
```

此版本的純 `orca serve` 在實測中未提供外掛服務。尚未支援 Orca Mobile、原生 Agent Chat、ACP 續聊或從面板執行任務。原有工作樹與對話一律由 Harness 管理。
