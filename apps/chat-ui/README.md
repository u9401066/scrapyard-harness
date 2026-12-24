# Scrapyard Web

<!-- scrapyard:release -->

[Harness Server / Client v0.85.1](https://github.com/u9401066/scrapyard-harness/releases/tag/v0.85.1) · Web v0.82.1 · [VSIX v0.60.1](https://github.com/u9401066/scrapyard-harness/releases/download/v0.85.1/scrapyard-vscode-client-0.60.1.vsix)

<!-- /scrapyard:release -->

**Web v0.82.1**　[Orca Web 1.1.1](../../docs/orca.md) 以 v1.4.321 重新建置。部署時一起核對模組和兩份授權文件。舊模組無法通過這版校驗，請使用新的獨立目錄。

**v0.85.0 · [查看續跑狀態](../../docs/long-running.md#分段執行與中斷復原)**　手機點「工作流程」，桌面開「工作詳情」。選節點查看提交是否已復原。若顯示工作樹或寫入待核對，先查差異，再從看板決定下一步。

**v0.84.0 · [近期產出](../../docs/local-quality.md)**　在自主改進的「模型狀態」查看各階段的分母。逐輪紀錄會說明被攔下的讀取、修改或工具要求。

**v0.83.0 · [IDE 節點中心](../../docs/dispatch.md)**　在手機或桌面查看已配對工作區的 IDE，篩選狀態或搜尋語言，再回到指定對話執行診斷。背景分頁會停止更新。

**v0.82.0 · [跨裝置診斷與同步](../../docs/connect.md#多個工作樹節點)**　已配對的 Orca 工作台和輕量聊天共用 IDE 面板。選擇診斷節點與語言，查看檔案數、錯誤、警告和耗時。工作樹同步有獨立目標。指定節點斷線後請重選，結果未知時先確認磁碟狀態。

**Web v0.78.0**　Orca 工作台與輕量版共用 IDE 狀態列。顯示已選對話的連線數和工作樹狀態，SSE 中斷後停止顯示舊狀態。使用[已配對的工作區交接到編輯器](../../docs/connect.md#對話與遠端工作樹)。

**Web v0.77.0**　主工作台搭配 [Orca Web 1.1.0](../../docs/orca.md#專案與獨立對話)。專案只列明確連結的對話，搜尋涵蓋整個專案的儲存庫。「定位目前對話」清除遮住它的篩選並展開所屬專案。輕量版同樣支援分組、最近更新、待核准、封存與專案直達。

**Web v0.76.0**　在 Orca Web 或輕量工作區開啟「專案管理」，可跨來源勾選、同一表單匯入、複製配對連結。手機保留底部確認列。從聊天轉為專案時，逐庫選擇參照或獨立規劃，選填 README 先顯示預覽。見[雙裝置驗收](../../docs/project-hub.md)。

**Web v0.75.0**　在專案對話展開[子代理活動](../../docs/agent-activity.md)，點一列看時間軸。桌機、手機瀏覽器和輕量模式使用相同活動。返回或按 Escape 保留原草稿。收件匣的維護者回放把原版與候選分開計分。

**Web v0.74.0**　從「收件匣 → 自主改進」看主題與進度，點任一稿就能定位到工具步驟。手機點「選擇主題」切換清單，右上角保留逐輪紀錄和模型狀態。[操作與判讀](../../docs/improvement-inbox.md)

**Web v0.73.0**　在「收件匣 → Glimmer」檢查 Glimmer、Inkling 和 DS1214 的派工狀態。點模型看原因與剩餘額度，點歷史紀錄可核對當時執行的模型。入口仍是 `/orca?view=glimmer`。

**Web v0.72.0**　批次送出程式碼審查意見時，若回應遺失，可在原分頁用相同選取重試。伺服器依同一對話和版本核對，只有確認已寫入後才清除選取。停用分頁儲存時只在目前頁面保留重送識別。

**Web v0.71.0**　在設定的組裝圖切換回合，對照預覽、工具數量上限、工作階段、撤權及驗收。每頁顯示 12 筆。

**Web v0.70.0**　程式碼複製保留原始換行、空行與縮排。未閉合的回覆仍可複製目前已收到的內容。

**Web v0.69.0**　工作者頁面沿用逐輪收據。另有一組管理員可重播的合成評測，測試用的模型切換不影響網頁對話。

**Web v0.68.0**　收件匣的背景工作列分開顯示兩個模型。展開一輪可查看測試、審查與採納。單筆收據損壞時會標出缺口。

**Web v0.67.0**　展開對話上方的「單次輸出上限」，可看見階段、限制原因和最近一次重試。Web 透過 SSE 接收本對話的計畫。中斷的回答顯示未完成提示，保留編輯中的草稿與焦點。詳見[跨端驗收](../../docs/client-ports.md)。

**Web v0.66.0**　空程式碼區塊與 VS Code 共用行數規則，空字串顯示 0 行。部署自主工作者後，聊天輸入列與 Ctrl+K 都能直接開啟「Glimmer 進度」。面板預先展開最新一輪，可回到任務清單或關閉後續寫。以 [Chromium 三種視窗](../../docs/tool-quality.md)量測點擊與捲動。未設定工作者時不顯示捷徑。

[三方 Agent 實測](../../docs/agent-arena.md)由維護者在獨立環境執行。Web 的 Glimmer 收件匣只顯示自主改進工作者，評測不會寫入你的對話、開啟新任務或提供外部 CLI 執行權。

已配對的 Orca Web、輕量 Web 與手機共用「收件匣 → Glimmer」。也可開啟 `/orca?view=glimmer` 或 `/workspaces?view=glimmer` 直接查看。選一輪即可查閱階段、角色、工具、耗時、錯誤和驗收狀態。執行中繼續更新並保留已展開的紀錄。伺服器部署方式見[部署手冊](../../docs/deployment.zh-TW.md)。

**Web v0.63.1**　「任務看板 → 目標與驗證」會列出實際可用的驗證者，專案撤回角色後要重新選擇。待核准的計畫要先退回再調整。參見[長任務操作](../../docs/long-running.md)。

**v0.63.0**　重試沿用同一則訊息的 ID。重新輸入同一句話會建立新回合。相同附件只在送給模型時合併，歷史仍保留原清單。詳見[上下文與重送](../../docs/input-refinement.md)。

**Web v0.62.1**　在專案對話中可以要求「只搜尋 `src/**/index.ts`」。Server 會包含 `src/index.ts` 和深層檔案，排除同名前綴的目錄。搜尋範圍與限制見[操作範例](../../docs/search-scope.md)。

**Web v0.62.0**　重新連線後請在原對話查看任務。暫停與待核准狀態會保留。若中斷的寫入顯示 `BLOCKED`，先核對工作樹和工具結果，再決定是否重試。[Gateway 診斷與故障恢復](../../docs/gateway.md)

**Web v0.61.1**　在專案對話指定 .mts、.cts、.mjs 或 .cjs 檔案，可請 Agent 先預覽 AST 改寫。核准後從程式碼變更核對實際差異。[本機 Agent 的交付與驗收](../../docs/local-subagent.md)

**Web v0.61.0**　在一般工作區或 Orca Web 開啟「工作詳情 → 任務看板 → Harness²」。有試驗時可看四階段的用量、失敗訊號、合成寫回與跨題支持。在「工作區與同步」指定本機審查分支，核對提交及檔案數。同名衝突換新名稱，不會推送或合併 main。[實例與簡報](../../docs/self-improvement-0.64.md)

**Web v0.60.0**　一般對話從「更多對話工具 → 思考強度」調整，首次設定會建立對話並保留草稿。專案從「任務看板 → 執行控制」調整，在「上下文」核對推理、回答及最近觀察值。Web 工作台停用遠端媒體自動載入、Hub 搜尋和託管工作流。[網路界線](../../docs/local-inference.md)

**v0.62.0 · [最近一次視窗規劃](../../docs/context-compaction.md)**　在「任務看板 → 上下文」查看本次目標、送模上限、限制原因與累計截斷。上限代表可用空間，實際用量以模型回報為準。按重新整理即可更新。

**v0.61.1 · [工作台的修改審查](../../docs/failure-evidence.md)**　核准計畫後，伺服器會把符合權限與大小限制的單檔差異交給 Verifier。可在任務看板確認是否完成，再從程式碼變更查看實際交付內容。HTTP 成功只表示伺服器已回覆。

**v0.61.0 · [Orca Web 工作台](../../docs/orca.md)**　安裝獨立 renderer 1.0.1 後從首頁進入工作台，側欄可切回輕量版。兩者共用 ChatLayout、ChatWindow、配對、草稿與審核。從根目錄執行 `npm run orca:web -- <renderer-dir>` 核對來源，再以 `npm run test:orca:web -- <renderer-dir>` 驗證兩個已配對的瀏覽器。

**v0.60.0 · [Orca 原生對話](../../docs/orca.md)**　在已配對的瀏覽器檢視原對話，核對計畫版本及工具請求。Orca 的 CHAT 授權不能代替 Web 裝置配對或核准。

**v0.59.0 · [Orca 桌面唯讀面板](../../docs/orca.md)**　從 Orca 選取任務，以已配對的瀏覽器回到同一個對話。第一次開啟的瀏覽器仍須獨立配對。

**v0.58.0 · [計畫版本、復原與用量實測](../../docs/self-improvement-0.58.md)**　核准或退回只作用於所見版本。修復千筆事件後恢復舊補丁、寫入後檢查點失敗與模型耗用漏記。調整外掛的驗收文字判斷，超長等待及無法序列化的內容採保守處理。

**v0.57.0 · [依角色與任務組裝 Agent，核對外掛啟動條件](../../docs/plugin-activation.md)**　在工作區的 Agent 配方依角色和任務限制外掛，或在除錯時加入角色可用的本機唯讀歷史與搜尋。組裝圖分開顯示預覽、最近送模的工具與實際呼叫結果。Web、VS Code 共用配方差異。技能探索延後讀取正文，聊天、規劃和執行尊重供應者限流等待。

**v0.56.0 · [先聊天，再把原對話轉為專案](../../docs/chat-to-project.md)**　一般對話完成一輪問答後，按「轉為專案」加入現有專案、用既有儲存庫成立專案，或在 Harness 主機建立新 Git 儲存庫。可從對話挑選內容，核對工作目標與驗收條件。原對話 ID、歷史和草稿保留。VS Code 的「轉為專案」命令會開啟同一段對話的 Web 確認畫面。

**v0.55.1 · [修復小螢幕核准時需求被捲走](../../docs/workspace-desk.md)**　手機審閱使用實測輸入區高度。320 × 680 的單步範例可同時看到完整需求與核准操作。

**v0.55.0 · [手機審閱計畫與跨裝置交接](../../docs/workspace-desk.md)**　手機同屏審閱需求與核准，流程與驗證之間可保留草稿。Web 和 VS Code 使用同一套對話標題。

[![Review a plan beside the workflow in the same conversation](../../docs/images/desk-55-desk.png)](../../docs/workspace-desk.md)

Open **收件匣** for pending work and **專案** to coordinate repositories. The composer menu holds repository management, draft sharing and side chat. Open **工作詳情** for workflow, board, checkpoint review and verification. On phones choose **更多 → 驗證**. Find the VSIX, GitHub, theme and pairing help in the sidebar footer menu.

<details>
<summary>v0.51 至 v0.54 工作區變更</summary>

**v0.54.0 · [搜尋工具所屬的外掛與角色](../../docs/workspace-desk.md)**　同一份已授權目錄支援五類能力搜尋，設定依組裝、權限與偏好分組。

**v0.53.0 · [在工作詳情核對流程與驗證紀錄](../../docs/workspace-desk.md)**　將四種工作檢視集中到一個面板，核對預期條件與已執行的基準檢查。

**v0.52.0 · [在需求旁審閱計畫](../../docs/workspace-desk.md)**　計畫核准回到對話內，保留真實訊息、分支操作和個別工具授權。

**v0.51.0 · [分開收件匣、專案與儲存庫](../../docs/workspace-desk.md)**　側欄直達跨庫專案與收件匣，來源管理另有入口。

</details>

**v0.50.0 · [專案工作總覽與交付追蹤](../../docs/project-model.md)**　從任務中心搜尋跨庫工作、查看交付進度，直接前往對話、流程與變更。GitHub App 連結、Agent 配方和環境驗證集中在同一項工作。

[專案工作操作手冊與 GitHub App 授權](../../docs/project-model.md) · [桌面](../../docs/images/project-work-board.png) · [手機](../../docs/images/project-work-mobile.png)

<details>
<summary>v0.43.1 至 v0.49.0 的功能與限制</summary>

**v0.49.0 · [讓工作選擇 Agent 配方與執行策略](../../docs/project-model.md)**　每庫可在計畫核准前預覽配方、角色工具數與主機路由，選擇執行和驗證方式。

**v0.48.0 · [GitHub App 工作連結](../../docs/project-model.md)**　完成安裝後，已配對瀏覽器可連結 GitHub App，預覽指定 Issue 或 PR，確認後將連結與狀態附在工作項目。

**v0.47.0 · [跨庫交付與整體驗收](../../docs/project-model.md)**　可指定先交付的儲存庫。其餘庫在收到人工確認的摘要後各自規劃，最後按版本整體驗收。

**v0.46.0 · [多庫工作範圍與本機比對](../../docs/project-model.md)**　每庫可選擇僅供比對，並在 VS Code 直接對照本機檔案和 checkpoint。

**v0.45.0 · [可重建的驗證環境](../../docs/project-model.md)**　工作項目可按儲存庫保存多版驗證設定與結果。已用內建範例在兩個全新斷網容器實測兩種流程。

**v0.44.0 · [專案與工作項目](../../docs/project-model.md)**　從任務中心開啟「專案工作」，保存跨儲存庫的共同目標與驗收。工作階段保留各自的對話與核准，IDE 可見專案名和工作編號。

**v0.43.1 · [複製與派工核准](../../docs/workspace-desk.md)**　看板複製工作樹後，副本需重新核准。任務中心依相依與暫緩顯示可執行步驟。新建的溫度練習含建置檢查。

</details>

Open **安裝與連線** to compare this build's Web, Harness, Client and VSIX versions. The download uses the matching file in `static/downloads` when present at build time, otherwise it links to the pinned GitHub Release. Check [deployment and pairing](../../docs/connect.md) before switching a listener.

This workspace adapts [Hugging Face Chat UI](https://github.com/huggingface/chat-ui)
for Harness. It shares the root lockfile, `@scrapyard/protocol` contracts and
`@scrapyard/client` presentation exports. The Web app runs as a separate
process from Harness. One checkout contains both.

## Project sources

In **⋯ → 儲存庫管理 → 新增儲存庫**, create a test repository, select a folder snapshot or clone from GitHub. Folder upload is explicit and does not apply gitignore rules. Review the files before sending them to the shared workspace. For account access and one-time publication, see [project setup](../../docs/project-sources.md).

## Run

From the repository root, run `npm ci`, then follow the
[server instructions](../../README.md#hugging-face-chat-ui-workspace).
Use `npm run dev:web` for development or `npm run build:web` followed by
`npm run start:web` for the production build. Open
[the workspace](http://127.0.0.1:3080/) and approve the browser's
pairing code in VS Code or with the Harness CLI.

The Web server proxies requests to `SCRAPYARD_URL`, which defaults to
`http://127.0.0.1:8080`. Harness owns the model configuration, SQLite
database, device grants and session history. The browser receives an HttpOnly
device cookie. Keep the API on a trusted interface.

The production listener defaults to `HOST=127.0.0.1` and `PORT=3080`.
For a LAN listener, set both `SCRAPYARD_TLS_CERT` and `SCRAPYARD_TLS_KEY`
to certificate and key file paths. Set `ORIGIN` to the browser-facing URL
and advertise it with `SCRAPYARD_WEB_URL` on Harness.

The pairing page and navigation link to the matching VSIX and repository.
Set `SCRAPYARD_IDE_URL` to the public WSS endpoint ending in `/v1/ws` to
enable the editor launch links. Keep credentials out of this address. See
[installation, two-origin forwarding and HTTP 403 recovery](../../docs/connect.md).

## Project manager

Use **⋯ → 儲存庫管理** in the composer to check the Harness host, generate setup
instructions, select a saved repository group or fetch tracked upstream branches.
This screen requires Harness 0.14.0 or later. The server owns group revisions and
sync receipts. See [setup, permissions and recovery](../../docs/project-workspaces.md).

## Maintain

On phones the project tabs move to the bottom. The More drawer links to
execution controls, agent history, diagnostics and conversation switching.
The changes view includes a searchable checkpoint file tree. See
[Orca mobile provenance](src/lib/orca-mobile/README.md) for the MIT components,
the Svelte port and the source update procedure.

The entry points in `src/scrapyard/routes` use the shared chat layout and
workspace adapter in `src/lib/components`. Preserve the [license](LICENSE)
and [change notices](NOTICE.scrapyard) on updates. Record each upstream
revision in the [reference ledger](../../references/upstreams.yaml).

Install Chromium once with `npx playwright install chromium`. Stage the
intended changes and run `npm run precommit` at the root. It checks
the affected [client workflows](../../docs/client-ports.md) against passing
Chromium results. Report the selected flows only.
