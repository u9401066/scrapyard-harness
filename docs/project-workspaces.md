# 專案管理、環境建置與多 repo 同步

在 Web 輸入框旁按 **專案管理**。手機窄螢幕使用滑桿圖示。原有的 **加入專案** 仍能直接從伺服器上的本機 HEAD 開工。下方截圖使用三個暫存 Git 儲存庫，沒有使用私人專案資料。

<table>
  <tr><th>群組與上游</th><th>伺服器與專案建置</th></tr>
  <tr>
    <td><img src="images/projects-mobile.png" width="345" alt="手機版勾選共享型別、後端和前端，檢查上游差距與未提交修改" /></td>
    <td><img src="images/projects-setup.png" width="345" alt="手機版顯示 Node.js、npm、Git、目錄、執行模式和建置建議" /></td>
  </tr>
</table>

## 1　建置伺服器與 Web

使用 Node.js 24 或 22.17 以上、npm 11、Git，以及已核准的 OpenAI 相容模型。以下從 Harness 原始碼根目錄開始，使用兩個終端機。請把模型端點和名稱換成實際值。

```sh
npm ci
npm run build
mkdir -p repos data
export SCRAPYARD_REPOSITORY_ROOT="$PWD/repos"
export SCRAPYARD_DATA_DIR="$PWD/data"
export SCRAPYARD_MODEL_PROVIDER=openai
export SCRAPYARD_MODEL_BASE_URL=http://127.0.0.1:8001/v1
export SCRAPYARD_MODEL_NAME=agent
npm start
```

在第二個終端機執行 `npm run start:web`，開啟 [本機工作區](http://127.0.0.1:3080/workspaces)。在已連線的 VS Code 核對配對碼，或於同一台主機、相同資料目錄下執行 `node packages/server/dist/cli.js approve-web <瀏覽器顯示的代碼>`。遠端部署請依[連線與 TLS 說明](../apps/chat-ui/README.md)設定，私密金鑰只留在伺服器。

「環境建置」會顯示伺服器實際的 Node.js、npm、Git 版本、根目錄讀取權、資料目錄寫入權、模型供應者設定和背景工作上限。檢查不會發送模型請求。工具版本與目錄權限可協助排錯，無法保證每個專案的依賴都已安裝。

升級既有環境時，保留原來的根目錄、資料目錄、模型與連線設定，先備份 SQLite 再更新伺服器與 Web。伺服器啟動時會新增 `project_groups` 和 `project_sync_log`。若 Web 仍指向舊的獨立 checkout，請改由主專案的 `apps/chat-ui` 啟動。既有的執行程序需要重啟才能載入新版。

## 2　放入第一個專案

1. 根目錄應是所有 repo 的父目錄。只放可信任的專案，執行過程可能觸發該專案的 Git hooks、建置腳本或自訂工具。資料目錄應放在管理範圍外。
2. 「新增專案」能依 `owner/repository` 和本機名稱產生 GitHub clone 指令。到伺服器執行，私有專案沿用該主機的 Git 驗證。Web 不接收密鑰、任意遠端網址或任意 shell 指令。
3. 已有 checkout 可直接使用，也可把本機來源複製到伺服器根目錄。應至少有一次 commit。掃描器會跳過隱藏目錄、符號連結與 `node_modules`，最多搜尋六層，找到 repo 後停止向下搜尋。
4. 按 **重新掃描**。若清單仍是空的，確認環境變數在啟動服務的程序中生效，並確認目錄可讀。建立工作樹還需要來源 repo 可寫，資料目錄需有空間。

下例從 Harness 原始碼根目錄執行，將當前專案做成獨立的測試 clone。第二個終端機的變數需要自行設定為與伺服器相同的值。

```sh
export SCRAPYARD_REPOSITORY_ROOT="$PWD/repos"
git clone --no-local . "$SCRAPYARD_REPOSITORY_ROOT/scrapyard-harness"
```

## 3　設定每個 repo

在儲存庫那一列按 **建置設定**。選擇「本機 HEAD」或「已抓取上游」後，畫面依該次提交的普通檔案產生建議。未提交的檔案、符號連結與套件腳本內容不會作為建置指令載入。

| 根目錄線索                    | 建議的起點                                                    |
| ----------------------------- | ------------------------------------------------------------- |
| `package.json`                | 依鎖檔選用 npm、pnpm、Yarn 或 Bun。列出有宣告的 build 和 test |
| `uv.lock` 與 `pyproject.toml` | `uv sync --frozen`                                            |
| `requirements.txt`            | 先用 Python 建立虛擬環境，再安裝依賴                          |
| `Cargo.toml` 或 `go.mod`      | 列出 Rust 或 Go 建置和測試步驟                                |
| 無法辨識                      | 先檢閱 README 及開發文件。子目錄專案和特殊工具鏈需補充說明    |

展開 **專案設定**，選擇一般執行模式、修復次數、[Harness²](harness2.md) 比較方式及每題預算，產生可複製的 YAML。請把設定合併到目標 repo 根目錄的 `scrapyard.manifest.yaml`，保留其他欄位、hooks 和權限規則。新版工作樹會從選定提交讀取，既有工作樹不會自動更換設定。Harness² 需明確選用。

![選用 thorough、最多兩次修復與平行雙輪比較，產生 YAML 設定](images/projects-manifest.png)

**帶入建置計畫** 會在隔離的專案對話中加入可編輯草稿。檢閱後送出，再確認安裝所需的網路和腳本權限。此按鈕不會自行安裝依賴、修改設定或核准 ACT。若目前已有專案，會建立新對話，原有對話仍在清單中。

## 4　同步前端、後端與共用套件

1. 勾選最多 20 個儲存庫，選開工版本，按 **儲存群組**。群組記住選取順序與版本來源，不固定當時的 commit。群組由同一台 Harness 的已授權裝置共用。另一台裝置重新掃描即可取得，舊版本寫入會被拒絕。移除群組只會移除設定。
2. **重新掃描** 只查詢本機資料。按 **同步上游**，核對將連線的儲存庫與追蹤分支，再按 **確認抓取**。每批最多同時抓取三個 repo，每個遠端逾時 30 秒。只使用信任的伺服器上已配置的 HTTPS、SSH 或本機 Git 遠端。未追蹤的項目會跳過。
3. **本機 HEAD** 使用來源 repo 已提交的版本。**已抓取上游** 使用已下載的追蹤分支版本。兩者都不會包含來源目錄未提交的修改。按 **開啟** 時會逐庫核對指定 commit，若基準變更會拒絕並要求重新掃描。
4. 第一個勾選的 repo 沿用尚未綁定的對話與草稿。其餘各自建立 PLAN 對話、分支及工作樹。原對話若早已綁定，選取的 repo 都另開新對話。可從左側清單或 **繼續對話** 切換。
5. 各 repo 分別檢閱與核准。跨庫變更可先完成共用套件，再驗證後端與前端。此版本沒有讓單一 agent 跨庫寫入，也沒有跨庫原子合併、推送或回滾。

![上游已抓取，本機分支落後一筆提交，前端另有未提交工作](images/projects-fetched.png)

| 情況                   | 處理方式                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 抓取完成仍顯示「落後」 | 狀態比較來源分支與快取的上游。抓取不會執行 pull、merge、reset 或 push。要從最新上游開工，選「已抓取上游」                                         |
| 顯示分歧               | 本機和上游各有新提交。先選需要的基準，另外檢閱並處理整合                                                                                          |
| 未追蹤上游             | 在伺服器確認遠端和分支。例如已存在 `origin/main` 時，在該 repo 執行 `git branch --set-upstream-to=origin/main main` 再掃描                        |
| 一個遠端失敗           | 檢查主機上的 Git 連線與權限，按 **重試失敗項目**。實際抓取失敗後會保留紀錄，該追蹤分支須重新抓取成功才能透過管理面板開啟上游版本。仍可選本機 HEAD |
| 部分工作樹建立失敗     | 已建立的對話有獨立入口，面板只勾選未完成項目，修正後可重試                                                                                        |

## 測試與失敗證據

從 `5ecadad` 開始驗證時，專案管理 API 回傳 404。開發中的第一版在部分抓取失敗後仍能按下開工，且重新啟動後沒有失敗紀錄。使用本機暫存遠端製造無法連線的情況後，增加逐庫結果、失敗重試與寫回 SQLite 的測試。每次實際抓取會追加 repo、分支、上游名稱、時間和安全的結果摘要，不保存遠端網址或 Git 錯誤原文。

在桌面版實測三庫同步時，失敗訊息讓重試按鈕的下緣落在固定操作列後方。以 360 × 710 視窗重現後，將按鈕移到結果旁，並用瀏覽器點位檢查保護可按範圍。

- [伺服器回歸](../packages/server/tests/projects.test.ts) 核對權限、分支、版本、失敗重啟、群組衝突和未提交修改。
- [Chromium 回歸](../apps/chat-ui/src/lib/components/ScrapyardProjects.svelte.test.ts) 核對空目錄引導、建置草稿、同步確認與部分失敗。執行 `npm run test:web:browser` 可重跑瀏覽器流程。
