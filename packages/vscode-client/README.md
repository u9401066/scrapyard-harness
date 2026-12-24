# Scrapyard Harness

<!-- scrapyard:release -->

[Harness Server / Client v0.85.1](https://github.com/u9401066/scrapyard-harness/releases/tag/v0.85.1) · Web v0.82.1 · [VSIX v0.60.1](https://github.com/u9401066/scrapyard-harness/releases/download/v0.85.1/scrapyard-vscode-client-0.60.1.vsix)

<!-- /scrapyard:release -->

**與 Orca 搭配**　VS Code 直接連線至 Harness。桌面面板使用獨立的 VIEW 配對，原生對話 CLI 使用 CHAT。更新 [Orca 工作台](https://github.com/u9401066/scrapyard-harness/blob/v0.85.1/docs/orca.md) 後，已配對的 IDE 可以沿用原授權。

**v0.85.0 · [長任務檢查點](https://github.com/u9401066/scrapyard-harness/blob/main/docs/long-running.md)**　執行 `scrapyard.workflow`，從步驟選單查看已驗證提交、未提交變更、復原或待核對狀態。指引只影響下一次派工，選取已完成步驟會開啟網頁流程圖。

**v0.84.0 · [近期產出與停止原因](https://github.com/u9401066/scrapyard-harness/blob/v0.84.0/docs/local-quality.md)**　自主改進的排程區和文字報表列出有效提案、試作與行為測試。僅顯示分類，不傳入實際檔名與參數。

**v0.83.0 · [跨對話節點與工作樹保護](https://github.com/u9401066/scrapyard-harness/blob/v0.83.0/docs/dispatch.md)**　未儲存的編輯或核准期間變動會中止同步。共享磁碟會比對快照和修補內容。手動附加取代先前的重連計時器。

**v0.82.0 · [選擇提供給 Harness 的工具](https://github.com/u9401066/scrapyard-harness/blob/v0.82.0/docs/connect.md#多個工作樹節點)**　用 <code>Scrapyard: Attach Session</code> 連接受信任工作樹。機器設定 <code>scrapyard.nodeTools</code> 限定可用工具，空陣列只連接對話。降低權限會停止舊連線，新增權限須重新附加。工作樹與同步快照相符時只開啟差異檢視。

**VSIX v0.56.0**　從已配對的瀏覽器開啟這段對話，核對相同的 Harness 位址與對話後接續。遠端請用 HTTPS 根網址或 WSS 的 /v1/ws。要連接本機工具，請在受信任且符合工作樹的視窗執行 **Scrapyard: Attach Session**。詳見[連線、權限與手機檢視](https://github.com/u9401066/scrapyard-harness/blob/v0.81.0/docs/connect.md#對話與遠端工作樹)。

**VSIX v0.55.0**　與 Harness v0.80.0 共用 Client、Protocol 和對話 ID。專案分組與側欄寬度調整在 Web 工作台。IDE 可從現有清單續聊、審查與核准，保持原有裝置權限。

**VSIX v0.54.0**　用 **Scrapyard: Review GitHub or GitLab Project** 或 Web 的核准連結核對平台和帳號。每次發布另核對目的地、快照與公開範圍。讀取、單次發布及 PLAN 核准分開。收件匣可顯示近 24 小時探索量與等待驗證狀態。見[連線與發布](https://github.com/u9401066/scrapyard-harness/blob/v0.79.0/docs/project-sources.md)。

**VSIX v0.53.0**　展開主對話內的[子代理活動](https://github.com/u9401066/scrapyard-harness/blob/main/docs/agent-activity.md)，也可從任務樹點進單一代理。按 Escape 回到原稿。唯讀時間軸按執行 ID 區分平行工具與交接，收件匣另列後續驗收結果。

**VSIX v0.52.0**　點狀態列的 Glimmer 或執行自主改進進度命令，在唯讀面板按主題展開各模型的工作。可篩選待審與需處理項目，並保留文字報告。[操作與判讀](https://github.com/u9401066/scrapyard-harness/blob/v0.77.0/docs/improvement-inbox.md)

**VSIX v0.51.0**　從 Glimmer 進度命令看三台模型的選題額度、退避和驗證進度。DS1214 使用相同的 Harness WebSocket，IDE 不持有模型位址或派工權。

**VSIX v0.50.0**　組裝圖與背景進度沿用 Harness 授權。伺服器每次原生請求前核對模型清單。回應含委派標記時會拒收，傳輸中斷且無法確認送達時不自動重送。

**VSIX v0.49.0**　使用 Scrapyard 的組裝紀錄命令檢查當前對話，查看上一輪哪些工具被排除、哪些已提出請求或開始執行。

**VSIX v0.48.0**　對話辨識 CR、LF、CRLF 及混合換行的程式碼。顯示以可讀換行呈現，複製時保留收到的原文。

**VSIX v0.47.0**　對話仍使用配對的 Harness。補救對照在獨立測試工作樹執行，不會把編輯器的程式碼或對話交給另一模型。

**VSIX v0.46.0**　背景工作進度顯示來源模型、可選題餘額與最近驗收狀態。最早可選題時間仍受正式工作和人工暫停限制。

**VSIX v0.45.0**　展開主對話的「單次輸出上限」，查看加量、縮小修改範圍、重新產生或停止的原因。重連後從同一工作階段取得最近紀錄。重試計畫不保證工具已執行，請核對最後回覆與驗收結果。[操作與限制](https://github.com/u9401066/scrapyard-harness/blob/main/docs/client-ports.md)

**VSIX v0.44.0**　空程式碼區塊在兩端均顯示 0 行。共用 Client 將語法、修改範圍和行為測試分開呈現。行為測試「已執行」只代表有執行紀錄，採用結果見[獨立驗收](https://github.com/u9401066/scrapyard-harness/blob/v0.69.0/docs/tool-quality.md)。Web 新增一鍵進度入口，IDE 沿用狀態列和輸出面板。

[本機 Agent 對照](https://github.com/u9401066/scrapyard-harness/blob/v0.68.0/docs/agent-arena.md)由維護者獨立執行。擴充套件不會安裝 Pi 或 OpenCode，也不會把編輯器工作區或連線憑證交給評測器。

連線後點狀態列的 **Glimmer**，或執行「Scrapyard: Glimmer 自主改進進度」。唯讀面板透過 Harness WebSocket 更新最近 20 輪，依提案展開逐步角色與工具、耗時、用量和檢查結果。點「開啟文字紀錄」可查看輸出面板。毋須先建立對話。切換主機或斷線會清空前一個主機的內容。未設定工作者的伺服器不會顯示狀態列項目。詳見[伺服器設定](https://github.com/u9401066/scrapyard-harness/blob/main/docs/tool-quality.md)。

**v0.41.1**　組裝與工作流程的角色預覽會反映專案覆寫，配方若已過期請重新檢閱。預排指引及暫停會隨伺服器工作階段保留。新增和驗證多目標可從 Web 任務看板操作，詳見[長任務說明](https://github.com/u9401066/scrapyard-harness/blob/v0.66.1/docs/long-running.md)。

**v0.41.0**　跨 Web 與 VS Code 啟用同一份待處理技能只排一次。側聊引文依來源去重，兩個視窗同時提問時請先查看原討論串的回答。[輸入精煉](https://github.com/u9401066/scrapyard-harness/blob/v0.66.0/docs/input-refinement.md)由伺服器執行。

**VSIX v0.40.1**　連到 v0.65.1 Server 後，可在側欄指定 `src/[id]/**` 或 `src/**/index.{ts,tsx}`。混合搜尋的原始碼索引只涵蓋 Git 追蹤的檔案。跳轉前可用符號或行號交叉核對。

**VSIX v0.40.0**　搭配 v0.65.0 Server，關閉編輯器後可繼續已核准的任務。重新連線後在原對話檢查結果。中斷的寫入若被暫停審查，先用差異編輯器和工具收據核對。[常駐服務與診斷](https://github.com/u9401066/scrapyard-harness/blob/v0.65.0/docs/gateway.md)

**VSIX v0.39.1**　連到 v0.64.1 的 Server 後可在模組檔執行搜尋與改寫。用差異編輯器核對檔案，並檢查是否出現新診斷。[九項整合驗收](https://github.com/u9401066/scrapyard-harness/blob/v0.64.1/docs/local-subagent.md)

**VSIX v0.39.0**　附加至對話後，從命令選擇區執行 `Scrapyard: Show Harness² Comparison`。輸出面板列出各次結果、用量、寫回和可沿用策略。此查詢不會啟動 ACT。需要新比較時，在核准計畫後使用 `Scrapyard: Run Harness² (ACT)`。[操作與驗收](https://github.com/u9401066/scrapyard-harness/blob/v0.64.0/docs/self-improvement-0.64.md)

**VSIX v0.38.0**　選取對話後使用 `Scrapyard: Set Thinking Level` 或 `Scrapyard: More Thinking +`。強度隨 Harness 對話保存，Web 也能讀取。執行中按 `Scrapyard: Answer Now (Interrupt Thinking)` 可要求模型停止使用工具並回答。[預留規則](https://github.com/u9401066/scrapyard-harness/blob/v0.63.0/docs/context-compaction.md) · [本機執行條件](https://github.com/u9401066/scrapyard-harness/blob/v0.63.0/docs/local-inference.md)

**v0.62.0 · [自適應輸出與視窗規劃](https://github.com/u9401066/scrapyard-harness/blob/v0.62.0/docs/context-compaction.md)**　由 Harness 統一分配對話、規劃和執行預算。IDE 沿用同一個對話與審核，詳細數字在 Web 任務看板的「上下文」。安裝 VSIX 後請重新載入擴充宿主。

**v0.61.1 · [單檔修改的審查與用量](https://github.com/u9401066/scrapyard-harness/blob/v0.61.1/docs/failure-evidence.md)**　VS Code 和 Web 沿用相同的伺服器審查結果。缺少必要證據時，Verifier 可在原有範圍內再查驗。安裝此版 VSIX 後重新載入擴充宿主。

**v0.61.0 · [Orca Web 工作台](https://github.com/u9401066/scrapyard-harness/blob/v0.61.0/docs/orca.md)**　用 VS Code 開啟流程、配方及聊天轉專案時，連結會保留 session 和檢視，由 Web 主機選擇預設介面。已配對的瀏覽器不需另發 Orca 憑證。工作台左下提供 VSIX 下載及 GitHub 連結。

**v0.60.0 · [Orca 原生對話](https://github.com/u9401066/scrapyard-harness/blob/v0.60.0/docs/orca.md)**　從 IDE 檢視同一段對話與待核准計畫。CHAT 配對由可信任主機執行 approve-acp，IDE 的 VIEW 配對保持唯讀。

**v0.59.0 · [Orca 桌面唯讀面板](https://github.com/u9401066/scrapyard-harness/blob/v0.59.0/docs/orca.md)**　執行 <code>Scrapyard: Approve Web Browser</code>，輸入 Orca 的 VIEW- 代碼。核對權限後只開放狀態摘要，不授予 IDE 存取權。

**v0.58.0 · [計畫版本、復原與用量實測](https://github.com/u9401066/scrapyard-harness/blob/v0.58.0/docs/self-improvement-0.58.md)**　核准或退回只作用於所見版本。修復千筆事件後恢復舊補丁、寫入後檢查點失敗與模型耗用漏記。調整外掛的驗收文字判斷，超長等待及無法序列化的內容採保守處理。

**v0.57.0 · [依角色與任務組裝 Agent，核對外掛啟動條件](https://github.com/u9401066/scrapyard-harness/blob/v0.57.0/docs/plugin-activation.md)**　在工作區的 Agent 配方依角色和任務限制外掛，或在除錯時加入角色可用的本機唯讀歷史與搜尋。組裝圖分開顯示預覽、最近送模的工具與實際呼叫結果。Web、VS Code 共用配方差異。技能探索延後讀取正文，聊天、規劃和執行尊重供應者限流等待。

**v0.56.0 · [先聊天，再把原對話轉為專案](https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/docs/chat-to-project.md)**　一般對話完成一輪問答後，按「轉為專案」加入現有專案、用既有儲存庫成立專案，或在 Harness 主機建立新 Git 儲存庫。可從對話挑選內容，核對工作目標與驗收條件。原對話 ID、歷史和草稿保留。VS Code 的「轉為專案」命令會開啟同一段對話的 Web 確認畫面。

**v0.55.1 · [修復小螢幕核准時需求被捲走](https://github.com/u9401066/scrapyard-harness/blob/v0.55.1/docs/workspace-desk.md)**　手機審閱使用實測輸入區高度。320 × 680 的單步範例可同時看到完整需求與核准操作。

**v0.55.0 · [手機審閱計畫與跨裝置交接](https://github.com/u9401066/scrapyard-harness/blob/v0.55.0/docs/workspace-desk.md)**　手機同屏審閱需求與核准，流程與驗證之間可保留草稿。Web 和 VS Code 使用同一套對話標題。

Web and VS Code now share short conversation headings. The tree tooltip keeps the full title. Open the same session from the IDE to review changes against your local file. The [verification panel](https://github.com/u9401066/scrapyard-harness/blob/main/docs/workspace-desk.md) is in Web. A baseline receipt only describes the tested commit.

<details>
<summary>v0.51 至 v0.54 工作區變更</summary>

**v0.54.0 · [搜尋工具所屬的外掛與角色](https://github.com/u9401066/scrapyard-harness/blob/v0.54.0/docs/workspace-desk.md)**　同一份已授權目錄支援五類能力搜尋，設定依組裝、權限與偏好分組。

**v0.53.0 · [在工作詳情核對流程與驗證紀錄](https://github.com/u9401066/scrapyard-harness/blob/v0.53.0/docs/workspace-desk.md)**　將四種工作檢視集中到一個面板，核對預期條件與已執行的基準檢查。

**v0.52.0 · [在需求旁審閱計畫](https://github.com/u9401066/scrapyard-harness/blob/v0.52.0/docs/workspace-desk.md)**　計畫核准回到對話內，保留真實訊息、分支操作和個別工具授權。

**v0.51.0 · [分開收件匣、專案與儲存庫](https://github.com/u9401066/scrapyard-harness/blob/v0.51.0/docs/workspace-desk.md)**　側欄直達跨庫專案與收件匣，來源管理另有入口。

</details>

**v0.50.0 · [專案工作總覽與交付追蹤](https://github.com/u9401066/scrapyard-harness/blob/v0.50.0/docs/project-model.md)**　從任務中心搜尋跨庫工作、查看交付進度，直接前往對話、流程與變更。GitHub App 連結、Agent 配方和環境驗證集中在同一項工作。

Use **Scrapyard: 比對本機檔案與 Checkpoint** to compare one saved workspace file with its remote revision. The local snapshot stays in the editor. GitHub App connections for issues and PRs are authorized in the paired browser.

<details>
<summary>v0.43.1 至 v0.49.0 的功能與限制</summary>

**v0.49.0 · [讓工作選擇 Agent 配方與執行策略](https://github.com/u9401066/scrapyard-harness/blob/v0.49.0/docs/project-model.md)**　每庫可在計畫核准前預覽配方、角色工具數與主機路由，選擇執行和驗證方式。

**v0.48.0 · [GitHub App 工作連結](https://github.com/u9401066/scrapyard-harness/blob/v0.48.0/docs/project-model.md)**　完成安裝後，已配對瀏覽器可連結 GitHub App，預覽指定 Issue 或 PR，確認後將連結與狀態附在工作項目。

**v0.47.0 · [跨庫交付與整體驗收](https://github.com/u9401066/scrapyard-harness/blob/v0.47.0/docs/project-model.md)**　可指定先交付的儲存庫。其餘庫在收到人工確認的摘要後各自規劃，最後按版本整體驗收。

**v0.46.0 · [多庫工作範圍與本機比對](https://github.com/u9401066/scrapyard-harness/blob/v0.46.0/docs/project-model.md)**　每庫可選擇僅供比對，並在 VS Code 直接對照本機檔案和 checkpoint。

**v0.45.0 · [可重建的驗證環境](https://github.com/u9401066/scrapyard-harness/blob/v0.45.0/docs/project-model.md)**　工作項目可按儲存庫保存多版驗證設定與結果。已用內建範例在兩個全新斷網容器實測兩種流程。

**v0.44.0 · [專案與工作項目](https://github.com/u9401066/scrapyard-harness/blob/v0.44.0/docs/project-model.md)**　從任務中心開啟「專案工作」，保存跨儲存庫的共同目標與驗收。工作階段保留各自的對話與核准，IDE 可見專案名和工作編號。

**v0.43.1 · [複製與派工核准](https://github.com/u9401066/scrapyard-harness/blob/v0.43.1/docs/workspace-desk.md)**　看板複製工作樹後，副本需重新核准。任務中心依相依與暫緩顯示可執行步驟。新建的溫度練習含建置檢查。

</details>

Install the VSIX in the extension host running Scrapyard. In a Remote SSH window, check the remote installation separately. Reload the window if prompted. Compare the installed version with **安裝與連線** on the Web pairing page. The packaged manifest records the target Harness and shared Client under `scrapyardBuild`.

Open **Scrapyard** in the Activity Bar. The native conversation list shows the
same sessions as the Web client. Click a title to resume, or use **+** to
start a chat. A bell and count identify sessions waiting for plan or tool approval.
Open the session to review each decision. The conversation, composer and task
progress appear below the list.

The extension uses `ws://127.0.0.1:8080/v1/ws` on the extension host by
default, including a Remote SSH host. To select a different server, run
**Scrapyard: Connect to Harness** once. It requests a token if the server
requires one and saves it in VS Code SecretStorage for that endpoint.

## GitHub project approval

Run **Scrapyard: Review GitHub Project** in a trusted window connected to the same Harness. Compare the twelve-character code with the Web request. Read access includes private repositories for fifteen minutes. Publication requires a new approval for the displayed account, destination, visibility and snapshot. Return to the Web workspace to confirm. Reject any unexpected request.

## Agent recipes

With Harness 0.35.0 or newer, select an active project conversation. Run
**Scrapyard: Agent Recipes** from the Command Palette or the chat title bar.
Select **在 Web 管理配方** to save a combination of optional plugins, reading
strategy and edit preferences in that project. Return to VS Code to compare
tool counts by role and confirm in a trusted window. Only the selected
conversation changes. Switching sessions or cancelling discards the pending
action. An outdated plugin catalog requires creating a fresh recipe in Web.
Normal tool approvals remain in effect.

## Inspect agent plugins

Run **Scrapyard: Inspect Agent Plugins** with Harness 0.17.0 or later. Enter a
sample objective or press Enter for the default route. The extension sends the
sample to the connected Harness server. It opens the Scrapyard Agent Plugins
output channel with installed plugins, contract errors, role permissions and
the tools selected for each role. The preview does not call a model, start an
MCP process, run a tool or approve a request. Project-specific overrides,
subgoal verifiers and Harness² trials can have different tool sets.

## First connection from the Web

Download the VSIX from the pairing screen. Run **Extensions: Install from VSIX…**
and select the downloaded file. Return to the browser and choose **用 VS Code 連線**
or **用 Insiders 連線**. Confirm the server address in the editor. For a self-signed
server, select its public PEM certificate and verify the SHA-256 fingerprint with
the administrator using an independent channel. Only confirm a match. This adds
trust for this endpoint in Scrapyard only. Enter the operator-supplied token
if prompted. Return to the pairing screen and approve your own browser separately.
Use **Scrapyard: Connect to Harness** if URL handlers are unavailable.

## Side Chat

With Harness 0.12.0 or later, select part of a Scrapyard reply and right-click
**在側邊對話中提問 (Ask in Side Chat)**. The **側邊提問** button also works on a
whole reply. Ask a question in the adjacent editor. To ask about the latest
visible turn while work continues, enter `/btw Why is the retry capped?` in
the main composer or run **Scrapyard: New Side Chat**.

The panel shows the selected passage and its own replies. The server sends
up to 50 visible messages through the selected turn (24,000 characters) and
up to 20,000 characters of follow-ups to the configured chat model. A selection
can contain up to 4,000 characters. Later parent turns stay out of scope.
Completed exchanges are saved in Harness SQLite. Expand the parent row to
reopen one. Switch back to that parent before asking another question.
Closing a panel discards unsent text.

Side chats have no tools or approval controls. **帶回主對話草稿** appends a
reply to the original composer for editing. You choose when to send it.
The feature uses the Scrapyard server and requires no Copilot account.

## Project sessions

Use **Scrapyard: Plan Task** to generate a plan. Review it in the **Scrapyard Task Route** view before using **Scrapyard: Approve Plan** and **Scrapyard: Run ACT**.

After attaching, **Scrapyard: Open Session in Web Workspace** opens the same
session in the integrated Web client. Set `scrapyard.webUrl` when the UI
uses a different hostname or port. The link carries only the session UUID.

Messages and task status appear live beside the editor. Use the repository
action in the conversation header to attach a project after starting a chat.
On a trusted extension host running Harness locally, the project picker can
also clone a repository using VS Code's Git provider.

Opening a registered session worktree in a trusted window attaches that window
as its coding node. Other windows can join the chat. Closing either client
leaves the server session running. On a browser's first visit, use the VS Code
or Insiders link and approve the matching code. On a different machine, enter
the code with **Scrapyard: Approve Web Browser**. The browser opens the
requested conversation automatically and remembers the authorization.

Use **加入選取程式碼** to put a selection from the linked, trusted worktree in
the draft. **程式碼變更** opens an immutable checkpoint in VS Code's diff
editor. **診斷紀錄** shows recent event types on demand. A new remote event
preserves the draft, editor focus, scroll position and expanded code blocks.

With extension 0.10.1 and Harness 0.12.2, the same panel lists
`MODEL_RESPONSE_REJECTED` for a rejected model reply and `KERNEL_FAILURE`
for a failed execution attempt. A later success can follow either event.
The panel shows event types and timing. Detailed records stay on the server.

## Run Harness²

Connect to Scrapyard Harness 0.13.0 or later and approve the plan. In the
Command Palette, choose **Scrapyard: Run Harness² (ACT)**. Pick one comparison
(4 executions per ready task), two sequential rounds (8) or a parallel pool
(8 with up to two running at once). Press Escape to cancel the choice.
Only a verified composition can update the session worktree. The **診斷紀錄**
panel shows `HARNESS2_TRIAL` and `HARNESS2_ADOPTED`. Use the ordinary
**Scrapyard: Run ACT** command for the server's default profile.

## Workflow

In a project conversation, run **Scrapyard: Workflow** from the Command
Palette or the chat toolbar. Pick an upcoming step and a recipient. The
server saves the note until that step is claimed. Choose the graph option
to edit or withdraw notes and inspect delivery history on the Web.
Switching conversations cancels an unsent operation.

With Harness 0.41.0 and the 0.17.0 extension, the picker shows held steps.
Selecting a blocked step adds a note only for the next attempt. Saving a
note never restarts work. Use the Web graph to hold or release a step.
