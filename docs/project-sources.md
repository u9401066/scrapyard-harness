# 從一個資料夾到 GitHub 或 GitLab

混合多個來源及從對話建立新庫，請看[專案管理](project-hub.md)。

從 Web 輸入框的「⋯ → 儲存庫管理 → 新增儲存庫」開始。每次新增都建立獨立目錄，遇到同名就停止。匯入的專案會出現在這台 Harness 的共用清單。只有想讓其他已授權成員存取的內容才適合匯入。

![新增方式與溫度換算練習](images/project-source-sample.png)

## 選擇來源

| 手上的東西                | 操作                                                                   | 之後怎麼同步                                           |
| ------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------ |
| 還沒有程式碼              | 選「測試專案」，按「建立測試專案」                                     | 本地 Git 專案，可直接開對話                            |
| 筆電或手機資料夾          | 選「本機資料夾」，選取目錄、展開清單、取消勾選不需要的檔案，再確認匯入 | 一次性快照，不會寫回原資料夾                           |
| Harness 主機上的 Git 專案 | 已在專案根目錄下就按「重新掃描」，其他位置可依下節建立追蹤副本         | 抓取新提交時選「同步上游」，從「已抓取上游」啟動新對話 |
| GitHub 公開專案           | 輸入 `octocat/Hello-World` 或完整 GitHub HTTPS 網址，確認複製          | 追蹤預設分支                                           |
| GitHub 私人專案           | 按「連線 GitHub」，核准讀取後從清單選取或輸入完整專案名稱              | 追蹤預設分支。之後抓取需主機 Git 亦已完成驗證          |
| GitLab 公開專案           | 選 GitLab，輸入 `gitlab-org/project-templates/express` 後確認複製      | 支援 gitlab.com 的巢狀群組預設分支                     |
| GitLab 私人專案           | 先按「連線 GitLab」，在 IDE 核准後選擇成員專案                         | 抓取需要主機 Git 另有讀取權限                          |

**第一個練習**　建立 `temperature-lab` 後開啟專案，請 Agent 加入華氏轉攝氏並補上冰點與沸點測試。先看 PLAN，核准後再執行。原本的兩個測試可在專案目錄用 `node --test` 重跑，不需安裝外部依賴。

![確認本機檔案清單後才上傳](images/project-source-local.png)

瀏覽器匯入上限為 1,000 個檔案、合計 16 MiB、單檔 512 KiB，需在 10 分鐘內完成。略過依賴、建置目錄、常見機密名稱與大部分隱藏檔，保留 `.gitignore`、`.editorconfig`、`.prettierignore` 和 `.dockerignore`。**不套用 .gitignore 規則**，請逐檔檢查，尤其是設定檔、私有資料與不應分享的檔案。只傳入勾選檔案的名稱和內容，原始的 Git 歷史、空目錄與執行權限不會跟著上傳。瀏覽器不支援資料夾選取時，改用主機 Git 或 GitHub。

## 保留同機 Git 的持續連結

在 Harness 主機設定好與服務一致的 `SCRAPYARD_REPOSITORY_ROOT`。原始 Git 目錄需有初始提交，目的地須在來源工作樹外。從原始儲存庫根目錄執行下列指令，或在「本機資料夾 → 想要持續同步本機 Git？」複製指令。

```sh
git clone --no-local --single-branch -- "$PWD" "${SCRAPYARD_REPOSITORY_ROOT:?請先設定專案根目錄}/my-project"
```

複製後重新掃描。在原始資料夾提交下一個版本，再從 Web 確認抓取。同步只更新追蹤分支，不會合併或修改已開啟的對話。若瀏覽器與 Harness 不在同一台機器，請用資料夾快照或共同可用的 Git 遠端。

![不同來源都可開啟工作階段，匯出按鈕在每個專案旁](images/project-source-repos.png)

## 連線 GitHub

主機管理員以執行 Harness 的帳戶安裝 [GitHub CLI](https://cli.github.com/manual/gh_auth_login)，完成 `gh auth login --hostname github.com`。確認帳號有權讀取來源，發布時還需建立個人儲存庫與寫入內容的權限。在 Harness 服務設定 `SCRAPYARD_PROJECT_GITHUB=1` 並重啟。預設關閉。此開關不會開啟模型的 GitHub 外掛。公開複製使用 Git，無需登入。

1. 在 Web 按「連線 GitHub」，點 VS Code 或 Insiders，或在已連線的可信任視窗執行 **Scrapyard: Review GitHub or GitLab Project**。
2. 比對 12 位代碼、帳號與動作。核准後回 Web 按「已核准，載入儲存庫」。每頁 30 筆，可篩選本頁或直接輸入名稱。連線使用主機共用的 GitHub 帳號，沒有個人 OAuth。只對可信任的人員授權。
3. 讀取核准綁定裝置與帳號，有效 15 分鐘。使用「中斷連線」提早撤銷。瀏覽器不接收 GitHub 存取權杖。授權與尚未完成的匯入僅保存在程序記憶體，服務重啟後需重來。

僅支援 github.com 的預設分支。拒絕空庫、符號連結和子模組。大型儲存庫可能因主機限制而逾時。先檢查來源是否可信，複製不會自動執行專案腳本。

## 連線 GitLab

公開複製只需要 Git。讀取私人專案或建立個人庫時，管理員以 Harness 的服務帳戶安裝 [GitLab CLI](https://docs.gitlab.com/cli/)，本次核對 1.141.0。先確認此帳戶的系統鑰匙圈已解鎖，服務可以使用相同的使用者工作階段與 glab。使用[裝置登入](https://docs.gitlab.com/cli/authentication/)完成主機認證，不要將權杖填進 Web、聊天或 Git URL。

```sh
glab auth login --hostname gitlab.com --device
```

1. 管理員在 Harness 服務加入 `SCRAPYARD_PROJECT_GITLAB=1`，閒置時重啟。確認帳號具備所需的 API 與 Git 存取權。此開關預設關閉，獨立於 GitHub。
2. 在「加入儲存庫 → GitLab」按「連線 GitLab」。從已配對的可信任 VS Code 或 Insiders 視窗核對平台、帳號、代碼與動作，再回到 Web 載入專案。每頁最多 30 個成員專案。裝置的讀取核准有效 15 分鐘。結束後請中斷連線。
3. 可輸入 `群組/子群組/專案`。僅接受 gitlab.com 的預設分支，空庫、符號連結和子模組會被拒絕。複製後屬於共用工作區。撤銷主機帳號讀取不會刪除已有副本。

本機整合呼叫 [glab api](https://docs.gitlab.com/cli/api/) 及 [Projects API](https://docs.gitlab.com/api/projects/)。Git HTTPS 停用重新導向，glab 使用固定主機和 HTTPS。未提供自管站台、群組建庫、合併請求或每位 Web 使用者的 OAuth。

## 將完成的工作匯出為新儲存庫

![匯出來源與預設私人](images/project-source-export.png)

1. 在「儲存庫」該列選「匯出」，選擇 GitHub 或 GitLab，再選擇專案 HEAD，或選同專案的 ACT 對話與指定 checkpoint。若要帶走 Agent 在隔離工作樹產生的成果，請選 checkpoint。
2. 輸入新名稱。預設為私人，選「公開」後任何人都能讀取。按「預覽匯出」，核對帳號、可見度、來源 SHA、檔案清單和授權。只接受一般檔案，會排除常見機密名稱、建置目錄以及包含 Actions 工作流程的隱藏目錄。上限 10,000 個檔案、32 MiB。敏感字串掃描無法保證完全找出機密。
3. 在 VS Code 核對新的單次發布要求。回 Web 輸入完整的 `owner/repository`，再按「確認私人發布」或「確認公開發布」。核准碼限 5 分鐘。若來源 HEAD、帳號或可見度變更，需重新預覽。
4. 只建立該帳號下的新儲存庫，以單一初始提交推送並核對遠端 SHA。未提交修改、原始歷史、其他分支、授權、對話和工具紀錄都不會上傳。來源的 origin 保持不變。若平台已建庫但推送或核對失敗，請先查看遠端，不會自動刪庫、覆寫或重試。

[手機畫面](images/project-source-mobile.png) · [環境建置與多專案同步](project-workspaces.md) · [測試範圍](client-ports.md#儲存庫管理)

參考 [Orca 專案與資料夾入口](https://orca.dev/docs/cli/reference) 和 [GitHub 儲存庫 API](https://docs.github.com/en/rest/repos/repos#create-a-repository-for-the-authenticated-user)。Web、核准與隔離實作由 Scrapyard 自行開發。
