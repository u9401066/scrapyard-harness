# Contributing

This project is Apache-2.0 licensed.

## 開發與提交

本專案參考 [NSForge 的開發與提交原則](https://github.com/u9401066/nsforge-mcp/blob/06562e359311a7289621801ca00989463f42621f/AGENTS.md)，配合 TypeScript 工作區調整。

- 早期開發直接替換過時介面，同步更新呼叫端、契約、測例與說明。保留已凍結的事件、記錄、來源與版本。
- 首次執行 `npm ci` 和 `git config core.hooksPath .githooks`。升級前對照穩定版與共用鎖檔，避免跳過解析或強制安裝不相容版本。
- 用 `npm run smoke` 快速驗證核心流程，無須暫存。測試用本機暫存庫和 SQLite，涵蓋工具權限、Plan/Act、checkpoint 還原、重啟恢復、WebSocket、IDE 與瀏覽器配對。無須外部模型。
- 暫存要提交的檔案後用 `git hook run pre-commit` 或直接 `git commit`。兩者都執行 `npm run precommit`。程式變更跑 smoke、增量編譯與受影響的測例。暫存 Svelte 元件或發版時，增量編譯後執行 Web 的 Svelte 型別檢查，防止瀏覽器可跑但型別契約已失效。暫存的 YAML（包括來源清單與工作流程）同樣由 Biome 檢查格式。一般說明文件只檢查暫存差異與格式，含發行資訊的 README 與記憶文件另核對版號。同一檔案的暫存內容和工作目錄若有差異，先整理要提交的內容。修好失敗案例再提交，報告只涵蓋實測範圍。
- 開發與發版預設只跑本機 pre-commit 選出的檢查。重大變更也一樣。僅在使用者明確要求本次變更執行或重跑[完整 CI](.github/workflows/ci.yml) 時，才手動啟動對應工作。push、PR、tag、發版和排程均不觸發 Actions。平常省略全庫檢查、效能基準與 pre-push 重測。

## 本機推論與工具

Scrapyard 自己的候選工作樹不預裝依賴。套用補丁時保留敏感路徑、程式整潔與診斷差異檢查，另以 `git diff --check HEAD --` 核對空白。結束時由 `scripts/worktree-check.mts` 離線解析變更及新增的 JS/TS，不執行候選程式。整合前仍須審查差異、安裝鎖定依賴並通過針對行為的測試和本機 pre-commit。

模型與評估限獲准的本機或私有服務。不要透過 DSH、MCP、外掛、IDE 或實驗指令委派雲端 Agent。開發前依[本機執行條件](docs/local-inference.md)確認 Linux 網路命名空間。使用合成資料測試拒絕、重新導向與子程序隔離。若受阻，保留錯誤並修正執行環境，不允許退回無隔離執行。

### 自我改進的本機提交

以通過審查的基準建立 session 工作樹，限定修改範圍並審核 PLAN。Harness² 的候選先用不需要安裝依賴的檢查。會自動提交的 fast ACT 或人工建立審查提交前，先在受信任的工作樹用鎖檔執行 `npm ci`，確認來源、測試範圍與 hook 內容。首次 pre-commit 會產生缺少的 SvelteKit 型別設定。在 Harness 的空網路命名空間內，專案 hook 以 util-linux 和 iproute2 建立另一層私有 loopback，降權後才執行離線 socket 測試。初始化失敗即中止，不借用主機網路。

同名 session 或審查分支不能強制重設。核對實際 diff、原本失敗的測例及副作用後，由維護者挑選確定的提交，使用 `git cherry-pick -x` 留下來源。一次任務驗證通過、合成結果寫回和維護者合併有各自的紀錄。

## 讓失敗留下可重現的證據

**Scrapyard 可以容許開發中的失敗，但每一次失敗都應該留下足以避免下次重犯的證據。**

1. 記下版本、最小觸發條件、預期和實際結果。重試成功後保留最初的失敗。偶發問題先記錄重現次數、限制與待驗證的假設。
2. 本機檢查若失敗，查看終端與 `data/failures/` 的重跑資訊。任務中途失敗可按 run ID 對照 `KERNEL_FAILURE` 與後續結果。指紋只能比對紀錄，無法還原原始內容。
3. 把可重現的問題縮成合成案例，先確認舊行為失敗，再提交修補和離線回歸測試。公開紀錄只保留必要的測試資料和統計，避免原始輸入、內網位址和機密。
4. 變更 agent 核心時，分別評估正確性、完成率、權限邊界和成本。以 `npm run eval:score` 離線核對[真實模型對照及反例](docs/failure-evidence.md)。一般 hook 不連模型。

## 每次移植都保留五項紀錄

1. 對照上游固定版本，按[登記說明](references/README.md)在 [upstreams.yaml](references/upstreams.yaml) 一起寫下來源、契約、能力清單、缺口清單與回歸測試。直接移植、使用 SDK、獨立實作和外部評測參考要分清楚。
2. 上游升版時，逐項比對可完成的操作、拒絕路徑與失敗恢復。修補缺口先重現問題，再改實作。保留原有 ID，新增測試並用 `closed_by` 連到本地已驗證的能力。
3. 修改客戶端時，同步[操作對照表](docs/client-ports.md)、`apps/chat-ui/scripts/port-coverage.ts` 和 `scripts/staged.mts`。瀏覽器首次安裝使用 `npx playwright install chromium`。
4. 暫存實作、測試及清單後，執行 `npm run ports:check -- --list` 核對內容，再跑 `npm run precommit`。日常只跑 smoke 和受影響案例。更新來源清單或發版時，所有登記案例均須實際通過。

## 開發告一段落就發版

一組可用功能完成時升次版，修正完成時升修訂版。同批功能與修正合併發一次。開發中間的提交與單純文件修改沿用原版號。由負責該階段的開發者或 agent 在本機收尾，不設排程，也不等待 CI。

1. 確認 `main` 已包含預計發出的變更。功能版使用 `npm run release:prepare -- minor "功能摘要"`，修正版使用 `npm run release:prepare -- patch "修正摘要"`。命令同步核心套件、內部相依、鎖檔、兩份 manifest 與協定版本。Web 和 VSIX 各自在自己的版號上套用同一種增量，避免重用包含舊 Client 的檔名。外掛獨立版號維持不變。
2. 補齊 `releases/vX.Y.Z.md` 的使用者可見變更、驗證範圍與已知限制。檢查工具寫入根目錄、Web、擴充套件 README 及兩份 activeContext 的版本區塊。人工補上 `.scrapyard/memory/` 的現況與 `memory-bank/` 的進度、決策與限制。交付方式若有改動，同步 AGENTS.md、本文與開發技能。核對差異並一併暫存。新增發版說明時，漏暫存版本文件會被拒絕。發版說明會讓 pre-commit 加跑跨端工作區、外掛與全部登記的移植回歸測試，包含 Web 和 IDE 的 Chromium 流程。提交成功後確認工作目錄沒有其他已追蹤變更。
3. 核對本機和遠端版本，確認 tag 與 Release 尚未使用。以已通過 hook 的 commit 建立附註 tag，將 main 與 tag 一起推送，再由本機 [GitHub CLI](https://cli.github.com/manual/gh_release_create) 發布。

```sh
set -eu
test "$(git branch --show-current)" = main
git diff --quiet
git diff --cached --quiet
tag="v$(node -p 'require("./package.json").version')"
sha="$(git rev-parse HEAD)"
git show "$sha:releases/$tag.md"
npm run package:vsix
npm run release:verify
vsix_version="$(node -p 'require("./packages/vscode-client/package.json").version')"
asset="packages/vscode-client/dist/scrapyard-vscode-client-$vsix_version.vsix"
git tag -a "$tag" "$sha" -m "Scrapyard Harness $tag"
git push --atomic origin "$sha:refs/heads/main" "refs/tags/$tag"
remote="$(git ls-remote origin "refs/tags/$tag^{}")"
test "${remote%%[[:space:]]*}" = "$sha"
gh release create "$tag" --verify-tag --title "Scrapyard Harness $tag" --notes-file "releases/$tag.md" "$asset"
```

若推送或發布中斷，先核對遠端 main、tag 解參照後的 SHA 和 Release 狀態。只有 tag 指向預期 SHA 且尚未發布時才補發。遇到衝突停止查明原因，保留既有 tag 與發版紀錄。

### 核對已部署的服務與編輯器

既有服務升級時，在安裝候選版、尚未重啟舊版時，使用相同的服務設定和候選執行檔跑 [gateway preflight](docs/gateway-preflight.md)。失敗就保留原部署。通過後再核對閒置與備份，切換後分開記錄秒級中斷、分鐘探測、裝置授權和待核准數。

1. 在新的發行目錄從相同 tag 和鎖檔建置 Server、Client 和 Web。將上述同一份 VSIX 放入該目錄的 `apps/chat-ui/static/downloads/` 後再建置 Web。保留前一版、配對資料和設定。確認無執行中工作，先用 SQLite 線上備份並完成完整性檢查，再切換 Server 及所有 Web 程序。
2. 以 GitHub Release 的資產 SHA-256 核對本機檔案，在管理範圍內使用實際執行擴充套件的 CLI 安裝該檔。若需重新載入，讓使用者儲存工作後再載入。不要強制關閉使用中的視窗。
3. 在原始 checkout 執行下列核對。`RUNTIME` 指向部署根目錄，`DIGEST` 是發行檔的 64 字元 SHA-256，`IDE` 是 `code` 或 `code-insiders`。工具使用 `unzip` 讀取 VSIX，指定的檢查失敗會回傳非零狀態。未指定的項目不算通過。

```sh
npm run release:verify -- --sha256="$DIGEST"
"$IDE" --install-extension "$asset"
npm run release:verify -- --runtime="$RUNTIME" --health-port=8080 --ide="$IDE" --sha256="$DIGEST"
```

4. 用每個正式 HTTPS 入口實測配對 POST、安裝資訊與下載檔 SHA-256。檢查憑證時間、主機名稱與信任鏈。保留來源檢查。切換失敗時還原上一版程序，先釐清資料差異再決定是否需還原備份。只在本機留下去識別的證據。回報時分別說明已發布、已部署、已安裝與已啟用的範圍。

## Source-origin rule

Do not copy upstream agent code, prompts, patches, or generated output into this
repository. Public repositories may be studied for concepts and observable
interfaces, then reimplemented independently in this TypeScript workspace.
Record references under `references/`.

One exception is Hugging Face Chat UI in `apps/chat-ui`. Maintain it in
this repository, preserve its Apache-2.0 LICENSE and attribution, identify
modified files, and update the recorded revision on upstream imports.
Use the root npm workspace and shared client exports. The second exception
covers selected MIT-licensed Orca mobile components and their supporting
utilities in `apps/chat-ui/src/lib/orca-mobile`. Preserve the license, credit
Lovecast, document source paths and revisions, and test mobile interactions.
Other Orca subsystems and Vibe Kanban remain workflow references.

Orca 的 MIT fork 與 scrapyard-orca-adapter 各自維護。依 [Orca 接入說明](docs/orca.md) 在獨立 checkout 編譯 Desktop 及 CLI，驗證外掛實際連線，記錄三方版本及失敗案例。更新 SDK 後重新建置 adapter，檢查產物與使用者授權。不要在 Harness 內複製額外的 Orca 原始碼。

原生對話使用獨立 CHAT 授權。以臨時專案驗證配對、未核准拒跑、原工作樹續聊、取消及撤銷。重建 Adapter 的 CLI 與面板，安裝封裝檔實測，再以已提交版本產生 fork 目錄的 commit 與摘要。[Luna 實驗](docs/orca-luna.md) 僅在使用者允許時手動執行，日常 hook 保持離線。

### 交付 Orca Web

在獨立 fork 發布 renderer 後，核對提交、tag、程式與兩份授權的摘要。同步 Web NOTICE、來源清單及 `src/lib/server/orca.ts`。依 [工作台部署](docs/orca.md) 從 Release 取回三個檔案，用 `npm run orca:web -- <目錄>` 驗證，再執行 `npm run test:orca:web -- <目錄>`。平常的 hook 使用離線介面測試。發行目錄另裝已核對的模組，`release:verify` 加上 `--orca=<目錄>`。測首頁、配對、輕量回退與 VSIX 下載。不可將獨立產物加入 Harness Git。

## 常駐服務交付

依 [Gateway 操作說明](docs/gateway.md)，使用隔離的 SQLite 和工作樹驗證中斷，禁止凍結或強制終止正式服務做測試。切換前確認沒有執行中任務並備份。切換後核對既有事件、核准與裝置授權，執行 `node packages/server/dist/cli.js gateway doctor`。若有已啟用的轉送器，核對它在 Gateway 重啟後仍能連線。長時觀測另記起點、漏測和失敗，不能把啟動觀測當作通過。
