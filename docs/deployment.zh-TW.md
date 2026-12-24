# Scrapyard Harness 部署手冊

建置後，可在已套用目標模型設定的終端執行 `node packages/server/dist/cli.js gateway capacity`。先確認每一項的來源和實際視窗，再進行閒置檢查、備份與切版。這個命令使用當前終端的設定，不會讀取其他服務的私密環境。詳見[路由校正](local-inference.md)和[輸出設定](context-compaction.md)。

## 01　先決定服務放在哪裡

以 **v0.70.0、單台 Linux 主機、單一受信任團隊** 為例。先在同機驗證，再開放 HTTPS。主機可以沒有 GPU，推論由已核准的本機或私網模型服務負責。

| 元件     | 範例入口                    | 責任                             |
| -------- | --------------------------- | -------------------------------- |
| Web      | `http://127.0.0.1:3080`     | 配對、對話、專案管理、事件串流   |
| Harness  | `127.0.0.1:8080`            | 工作樹、權限、工具、排程、SQLite |
| VS Code  | `ws://127.0.0.1:8080/v1/ws` | 同一對話、核准、差異檢視         |
| 模型     | `http://127.0.0.1:8081/v1`  | 獨立提供模型清單與對話推論       |
| Orca Web | 與 Web 同來源               | 選配的瀏覽器工作台               |

### 先確認部署邊界

- 瀏覽器經 Web 連到 Harness。VS Code 直接連 Harness。只有 Harness 接觸模型。模型服務與權杖都留在伺服器端。
- `gateway install` 只安裝 Harness。第 4 節另外建立 Web 服務。共享 Client 已隨套件建置，沒有額外常駐程序。
- 建議使用專用的一般使用者。持久資料、儲存庫和版本目錄分開。預留每個並行工作樹及其依賴的空間。
- 常駐執行已核准任務和自主提出新任務分開管理。第 7 節列出常駐能力與額外部署需求。

### 先檢查主機

需有 Node.js 24 或 22.17 以上、npm 11、Git、curl、GitHub CLI、Python 3、util-linux、systemd 使用者服務與原生套件建置工具。以下使用 Bash。同一個終端依序操作，任一步失敗先停止排錯。

```bash
node -v && npm -v && git --version && gh --version
systemctl --user list-units --no-pager >/dev/null
/usr/bin/unshare --user --map-current-user --net -- true
curl -fsS http://127.0.0.1:8081/v1/models
```

選擇只提供原生推論的服務，記下清單中唯一匹配的實體模型 `id`。若有虛擬 `agent` 或已知的代理路由器，請先改連模型本身。連接埠只作示例，無法單靠數字識別服務。端點還須支援 `POST /v1/chat/completions`。命名空間檢查失敗時，先修復主機的執行隔離，再開始代理任務。參見[本機推論限制](local-inference.md)。

## 02　取得同版程式和安裝包

只在**新目錄**安裝。範例把專案放在 `repos`、資料庫與工作樹放在 `data`。請勿把正式資料放在程式的發行目錄裡。

```bash
set -euo pipefail
umask 077
export BASE="$HOME/.local/share/scrapyard-harness"
export TAG=v0.70.0
export RELEASE="$BASE/releases/$TAG"
export REPOS="$BASE/repos" STATE="$BASE/data"
export CONF="$HOME/.config/scrapyard"
export SLUG=u9401066/scrapyard-harness
mkdir -p "$BASE/releases" "$REPOS" "$STATE" "$CONF"
git clone --branch "$TAG" --single-branch --depth 1 \
  "https://github.com/$SLUG.git" "$RELEASE"
cd "$RELEASE"
git rev-parse HEAD
npm ci
```

### 核對原生工具

在無需憑證、已核准的測試入口，可先執行下列合成檢查。請替換範例中的位址和模型名稱。核對八組結果的工具、用量、純文字標記和完成狀態。此檢查不用正式專案，無法證明後續修改會成功。若服務要求金鑰，請保留其驗證機制並使用受控測試環境。

```bash
npm run build:core
EVAL_BASE=http://127.0.0.1:8081/v1 EVAL_MODEL=local-model npm run eval:arena -- --probe-tools
```

### 把 Release 的 VSIX 放入 Web

先核對 Release 的 SHA-256，再建置 Web，這樣首次配對頁提供的檔案與發行版一致。GitHub CLI 需要有讀取此儲存庫發行資產的權限。

```bash
VER=$(node -p 'require("./packages/vscode-client/package.json").version')
ASSET="scrapyard-vscode-client-$VER.vsix"
DL="$RELEASE/apps/chat-ui/static/downloads"
mkdir -p "$DL"
gh release download "$TAG" -R "$SLUG" -p "$ASSET" -D "$DL"
DIGEST=$(gh api "repos/$SLUG/releases/tags/$TAG" \
  --jq ".assets[] | select(.name == \"$ASSET\") | .digest")
[[ "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]
printf '%s  %s\n' "${DIGEST#sha256:}" "$DL/$ASSET" | sha256sum -c -
npm run build
```

**預期結果**　摘要核對為 `OK`，`packages/server/dist/cli.js` 和 `apps/chat-ui/build` 都已產生。無法取得可信摘要時先停止。離線主機可從受信任的中繼機搬入同一組資產、鎖檔和核對過的摘要。

## 03　設定模型與常駐 Harness

下列範例只供首次安裝。先把 `local-model` 改成第 1 節看到的模型 ID。若模型在另一台已核准主機，修改模型 URL，保留 `/v1` 結尾。`openai` 指相容介面。可用本機回環或核准的私網 IP。

```bash
cd "$RELEASE"
test ! -e "$CONF/gateway.conf"
(
  set -C
  cat > "$CONF/gateway.conf" <<'CONFIG'
SCRAPYARD_MODEL_PROVIDER=openai
SCRAPYARD_MODEL_BASE_URL=http://127.0.0.1:8081/v1
SCRAPYARD_MODEL_NAME=local-model
SCRAPYARD_WEB_URL=http://127.0.0.1:3080
SCRAPYARD_CONTINUOUS_ENABLED=true
SCRAPYARD_MAX_CONCURRENT_SESSIONS=1
CONFIG
  node -e 'console.log("SCRAPYARD_API_TOKEN="+
    require("node:crypto").randomBytes(32).toString("hex"))' \
    >> "$CONF/gateway.conf"
)
chmod 600 "$CONF/gateway.conf"
```

- 在主機安全編輯設定。模型需要金鑰時另設 `SCRAPYARD_MODEL_API_KEY`。`SCRAPYARD_API_TOKEN` 供管理員與受信任的 IDE 連線使用，僅首次產生，請勿貼到聊天、URL、原始碼或 Web 設定。
- 上下文大小及輸出預留以模型實際配置為準，使用 `SCRAPYARD_CONTEXT_WINDOW` 和 `SCRAPYARD_CONTEXT_RESERVE_TOKENS`。先用單一並行工作測通。

### 安裝並驗證

```bash
loginctl enable-linger "$USER"
CLI=packages/server/dist/cli.js
node "$CLI" gateway install --root "$REPOS" --data "$STATE" --port 8080
node "$CLI" gateway status
node "$CLI" gateway doctor --port 8080
```

`linger` 可能需系統管理員設定。既有服務請直接看第 8 節。安裝命令固定程式、資料和專案路徑，埠號由啟動參數指定。等待初始化完成後再判讀 doctor。

## 04　啟動 Web，選配 Orca

先用輕量工作區測通。`ORIGIN` 要與瀏覽器網址完全一致。設定檔由 systemd 載入，路徑請寫絕對值，檔案內不會展開 `$HOME`。

```bash
UNIT="$HOME/.config/systemd/user/scrapyard-chat-ui.service"
mkdir -p "$(dirname "$UNIT")"
test ! -e "$CONF/web.conf" && test ! -e "$UNIT" || exit 1
(
  set -C
  cat > "$CONF/web.conf" <<'CONFIG'
HOST=127.0.0.1
PORT=3080
ORIGIN=http://127.0.0.1:3080
SCRAPYARD_URL=http://127.0.0.1:8080
SCRAPYARD_IDE_URL=ws://127.0.0.1:8080/v1/ws
SCRAPYARD_ORCA_WEB_DIR=off
CONFIG
  cat > "$UNIT" <<UNITFILE
[Unit]
After=scrapyard-harness-local.service
[Service]
Type=exec
UMask=0077
WorkingDirectory=$RELEASE/apps/chat-ui
EnvironmentFile=%h/.config/scrapyard/web.conf
ExecStart=$(command -v node) server.js
Restart=on-failure
RestartSec=3s
[Install]
WantedBy=default.target
UNITFILE
)
chmod 600 "$CONF/web.conf" "$UNIT"
systemd-analyze --user verify "$UNIT"
systemctl --user daemon-reload
systemctl --user enable --now scrapyard-chat-ui.service
```

### 選配工作台

```bash
renderer="$BASE/orca/scrapyard-web-v1.1.1"
mkdir -p "$renderer"
gh release download scrapyard-web-v1.1.1 -R u9401066/orca -D "$renderer"
npm run orca:web -- "$renderer"
```

驗證模組及兩份授權成功後，將 `web.conf` 的 `SCRAPYARD_ORCA_WEB_DIR` 改為該目錄的絕對路徑，在初裝時重新啟動 Web 即可。`/workspaces` 仍可單獨使用。參閱 [Orca 部署與桌面整合](orca.md)。

## 05　第一個使用者與測試專案

### 建立可丟棄的專案

Harness 掃描登錄根目錄下的儲存庫。先使用有初始 commit 的小型測試庫。請為服務帳號設定有效 Git 作者身分，工作樹建立 checkpoint 時會用到。

```bash
test ! -e "$REPOS/demo"
git init -b main "$REPOS/demo"
printf '# Demo\n' > "$REPOS/demo/README.md"
git -C "$REPOS/demo" add README.md
git -C "$REPOS/demo" commit -m "Initial demo"
```

### 配對與安裝

可選用[混合來源的專案管理](project-hub.md)。匿名複製不需登入。主機帳號讀取及發布由服務管理者分別設定 `SCRAPYARD_PROJECT_GITHUB=1` 或 `SCRAPYARD_PROJECT_GITLAB=1`。先依[連線步驟](project-sources.md)安裝並登入對應的 gh 或 glab，確認服務 PATH 及系統鑰匙圈可用，再逐一啟用。重啟後於「加入儲存庫」核對相應平台的連線按鈕。VS Code 核准與 Web 配對分開。

1. 在同一台主機開啟 `http://127.0.0.1:3080/workspaces`。遠端使用者請先完成第 6 節。配對頁可下載 VSIX 並前往 GitHub。
2. 在 VS Code 1.100 以上開啟命令選擇區，執行 **Extensions: Install from VSIX…**。依提示重新載入，執行 **Scrapyard: Connect to Harness**。輸入 `ws://127.0.0.1:8080/v1/ws` 或正式 WSS 入口。Remote SSH 的回環位置取決於擴充套件在哪台主機執行。
3. 透過受信任管道取得 IDE 權杖，交給編輯器的 SecretStorage。核對自己瀏覽器顯示的十位配對碼，再從已連線編輯器核准。僅用 Web 時，可由管理員在同一個資料庫核准。

```bash
read -r -p 'Browser code: ' CODE
node "$CLI" approve-web "$CODE" --database "$STATE/scrapyard.sqlite3"
unset CODE
```

### 第一次驗收

- 先純聊天，確認模型確實回答。再將 `demo` 加進原對話，要求在 README 加一行。先看 PLAN，核准後進 ACT。核對工作樹差異與測試結果，確認來源庫沒有被直接寫入。
- 關閉瀏覽器再開，應保留配對。Web 與 IDE 應指向同一對話。裝置授權與計畫或工具核准分開。
- 多庫請放在同一根目錄下的不同子目錄，分別檢查分支、上游及未提交變更。參見[專案來源與 GitHub、GitLab](project-sources.md)及[使用者連線手冊](connect.md)。

## 06　開放團隊入口與排錯

保留內部服務的 loopback 綁定。對外只開有可信 TLS 憑證的反向代理。以下假設正式網址為 `https://work.example`，需換成你擁有的網域。

| 位置                                 | 應設定的值或規則                                               |
| ------------------------------------ | -------------------------------------------------------------- |
| Web 的 `ORIGIN`                      | `https://work.example`                                         |
| Web 的 `SCRAPYARD_IDE_URL`           | `wss://work.example/v1/ws`                                     |
| Web 的 `SCRAPYARD_URL`               | `http://127.0.0.1:8080`                                        |
| Harness 的 `SCRAPYARD_WEB_URL`       | `https://work.example`                                         |
| 代理的 `/v1/ws`                      | 升級至 8080，保留 Bearer，拒絕瀏覽器 Origin，交由 Harness 認證 |
| 其他 `/v1/*`、`/mcp`、`/monitor`     | 不對外轉送                                                     |
| Web 頁面、下載與 `/workspaces/api/*` | 轉送至 3080，關閉 SSE 緩衝，允許長連線                         |

可信代理要限制 Host，重建轉送標頭，保留真實 Origin。兩個不同公開網址各用一個 Web 程序與對應的 `ORIGIN`。需套用設定時，在第 8 節的安全維護窗口進行。

### 常見故障

| 現象             | 優先檢查                                                                 |
| ---------------- | ------------------------------------------------------------------------ |
| 配對 POST 回 403 | 比對網址的協定、主機與埠，核對反向代理與 Web 設定，保留跨站保護          |
| 只有 Web 可用    | 檢查 WSS 路由、Upgrade、憑證和 IDE 權杖。HTTP 轉址不會自動建立 WebSocket |
| `/readyz` 回 503 | 逐項讀取 checks。若 model 為 false，核對模型 ID、認證與上游可達性        |
| 點下載拿到舊版   | 核對 Release 版本、建置前放入的 VSIX 及代理快取                          |
| 新專案不在清單   | 檢查服務帳號權限、Git 初始 commit 和登錄根目錄，再重新掃描               |

**驗收底線**　合法同來源請求能進入待核准，錯誤來源應被拒絕。用戶端連線網址不得包含權杖。不公開 SQLite、原始倉庫、模型 API 或任意終端。

## 07　常駐執行與品質管理

### 日常巡檢

```bash
cd "$RELEASE"
systemctl --user is-active scrapyard-harness-local scrapyard-chat-ui
node "$CLI" gateway doctor --port 8080
for path in healthz startupz readyz; do
  curl -fsS "http://127.0.0.1:8080/$path"
done
curl -fsS "http://127.0.0.1:3080/downloads/$ASSET" \
  | sha256sum
```

`healthz` 表示程序存活，`startupz` 表示初始化完成，`readyz` 另外檢查資料庫、排程器與模型清單。請再用一次合成任務證實生成與工具都可用。比對下載摘要與第 2 節結果。

| 機制               | 負責什麼                 | 驗收依據                       |
| ------------------ | ------------------------ | ------------------------------ |
| systemd 與 Gateway | 程序失敗後重啟、監看失聯 | doctor、重新啟動次數、監測缺口 |
| 持續執行器         | 在核准範圍內派工及續跑   | 任務租約、進度、暫停、阻擋原因 |
| 自主改進工作者     | 額外提出方向和候選 patch | 反例、重播、獨立評分、人工整合 |

基礎安裝不會啟用無限模型呼叫。現行管理主機的自主工作者與計時器另行佈建，公開 tag 不包含該主機的服務單元。移機需另備審核過的工作者版本、候選庫、資源上限、租約、暫停開關和證據目錄。先跑合成控制題，再開啟派工。禁止自動合併至 main。

已部署工作者時，在 `gateway.conf` 設 `SCRAPYARD_IMPROVEMENT_DIR` 為含 `status.json` 和 `runs/` 的私有目錄絕對路徑。授權配對後到 `/orca?view=glimmer` 或「收件匣 → Glimmer」查看。IDE 執行「Scrapyard: Glimmer 自主改進進度」。交付前補匯入預設遵守角色和工具權限，可設 `SCRAPYARD_DELIVERY_IMPORTS=false` 關閉。詳見[進度與工具實測](tool-quality.md)。

### 長時間觀測

```bash
node "$CLI" gateway soak --hours 72 \
  --output "$HOME/.local/state/scrapyard-observation/run-01"
```

使用全新輸出路徑，觀測程序需持續運作。記錄實際經過時間、缺樣、模型故障和程序重啟。`DONE` 仍要比對實際差異。遇到未確認的寫入，先檢查 checkpoint 和現場，不自動重播。詳見[常駐服務](gateway.md)、[長任務](long-running.md)和[本機候選審查](local-subagent.md)。

## 08　安全升級與回復

1. 在新版本目錄先完成第 2 節。保留舊目錄、原資料路徑、設定和版本號。記錄每個服務的啟動路徑與所有編輯器安裝位置。更新前先看發版說明和資料庫遷移。
2. 等待工作完成。檢查執行中任務、租約、待派工作與額外排程，保留人工暫停及所有待核准狀態。確認可維護後才切換。不可同時啟動兩個版本寫入同一份正式資料。
3. 備份資料庫並核驗。另備份工作樹、來源儲存庫和受保護的設定。下例使用線上 SQLite 備份，不直接複製忙碌中的主檔。

```bash
backup="$BASE/backups/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BASE/backups"
mkdir -m 700 "$backup"
python3 - "$STATE/scrapyard.sqlite3" "$backup/state.db" <<'PY'
import sqlite3, sys
from pathlib import Path
src = sqlite3.connect(Path(sys.argv[1]).resolve().as_uri() +
                      "?mode=ro", uri=True)
dst = sqlite3.connect(sys.argv[2])
src.backup(dst)
if dst.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
    raise SystemExit("Backup verification failed")
dst.close()
src.close()
PY
```

4. 用 `systemctl --user edit` 更新對應服務的 `WorkingDirectory` 和啟動檔案。覆寫 `ExecStart` 時先以空的 `ExecStart=` 清除原值，保留原本綁定、資料和專案參數。重新載入單元，在維護時段依序切換 Harness 與 Web。
5. 重跑第 7 節和配對驗收，確認原裝置授權仍有效，核對 GitHub、Web 及每台 IDE 的 VSIX。安裝完應重新載入並測連線。
6. 若失敗，先保留新資料與失敗證據。確認 schema 相容後才切回舊版程式。若需還原，先在隔離路徑驗證備份並處理切換後新增的資料，切勿直接覆蓋現場。

[版本組合與發版驗證](../CONTRIBUTING.md) · [連線與憑證](connect.md) · [部署後核對](gateway.md)

### 升級至 v0.75 或更新版本

已運作的服務在切換前先驗證候選執行檔，參閱[閘道唯讀預檢](gateway-preflight.md)。保留原有配對與待核准狀態，並依[短中斷觀測](gateway.md)分開閱讀事件和每分鐘報表。[主機維護的多模型排程](local-subagent.md)需要獨立安裝，單獨啟動 Web 不會建立背景工作者。
