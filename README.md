# Scrapyard Harness

**把好用的開源零件組起來，先讓一條工作流程跑通。用它做事，遇到缺口就補 patch，再用測試把功能留下來。**

**Scrapyard 可以容許開發中的失敗，但每一次失敗都應該留下足以避免下次重犯的證據。**

## 目前版本與安裝

<!-- scrapyard:release -->

[Harness Server / Client v0.85.1](https://github.com/u9401066/scrapyard-harness/releases/tag/v0.85.1) · Web v0.82.1 · [VSIX v0.60.1](https://github.com/u9401066/scrapyard-harness/releases/download/v0.85.1/scrapyard-vscode-client-0.60.1.vsix)

<!-- /scrapyard:release -->

**[Orca 整合與安裝](docs/orca.md)**　Web 使用經核對的獨立 renderer 1.1.1。桌面 fork 跟進 v1.4.321 並補上重啟後保留配對工作區的修正。任務、核准與執行仍由 Harness 管理。

**v0.85.0 · [長任務分段與復原](docs/long-running.md#分段執行與中斷復原)**　核准前逐步查看改動和驗收條件。背景工作按步驟輪替，重啟後先核對工作樹，再接續剩下的任務。

**v0.84.0 · [本機模型選題與試作品質](docs/local-quality.md)**　收件匣分列有效提案、草稿與行為測試，越界時顯示攔截原因。四題配對檢查從 11/16 到 16/16，合計 tokens 增加 1.3%。

**v0.83.0 · [跨對話 IDE 節點中心](docs/dispatch.md)**　搜尋工作樹、語言或工具，切回原對話診斷。實作代理可先讀明確指定的小檔案，保留原計畫限制。配對實測與架構缺口見圖解。

**v0.82.0 · [從手機選擇 IDE 工作樹節點](docs/connect.md#多個工作樹節點)**　在對話上方展開 IDE，選語言就能執行診斷。Harness 會選符合工具與語言的閒置節點，也可以手動指定。查看結果後，在工作區與同步另選套用目標。

**v0.81.0 · [從 Web 接續 VS Code](docs/connect.md#對話與遠端工作樹)**　用手機確認同一對話有幾個編輯器在線、遠端工作樹是否已連接。電腦上的瀏覽器可以直接交接給 VS Code 或 Insiders。Web 與 IDE 共用 Harness 的對話和審批，各自驗證裝置。

**v0.80.0 · [專案與獨立對話](docs/orca.md#專案與獨立對話)**　同一個儲存庫可對應多個專案，單獨開的聊天也能繼續獨立。從側欄展開專案、點箭頭直達專案工作，或依最近更新跨專案找對話。在 Orca Web 以定位按鈕找回目前對話，無需切換工作樹。

**v0.79.0**　[專案管理圖解](docs/project-hub.md) · [新增來源與發布](docs/project-sources.md) · [本機模型排程](docs/local-subagent.md)

在 Orca Web 或輕量版開啟「專案管理」，可以混選本機、GitHub 與 GitLab，編輯成員、複製連結，並把既有聊天整理成多庫工作。新庫可逐字核對 README，其他庫預設只供參照。

![商店平台的多庫專案編輯畫面](docs/images/project-hub-v079.png)

背景模型的近 24 小時探索次數改供觀察。新選題看待測數與最近失敗，持續保留人工暫停、使用者優先及提交審查。

**v0.78.0**　有派工的對話會在訊息下方列出[子代理活動](docs/agent-activity.md)。點一位代理，查看分工、交接、工具、耗時與回報，返回後可以接著寫原本的草稿。收件匣另附[四份真實候選的回放結果](docs/failure-evidence.md)。

**v0.77.0**　開啟[自主改進收件匣](docs/improvement-inbox.md)，先看要解決的問題，再比較各模型的嘗試。從時間線展開工具、檢查、退回原因與下一步。Web、手機和 VS Code 共用同一組判定規則。

**v0.76.0**　[本機自主改進](docs/local-subagent.md)可讓 Glimmer、Inkling 和 DS1214 輪流選題與試作。各自保留額度和退避，從收件匣查看模型狀態與待審差異。主機明確設定後才參與。

**v0.75.0**　升級前用 [gateway preflight](docs/gateway-preflight.md) 檢查候選版。共用[原生推論檢查](docs/local-inference.md)，[閘道觀測](docs/gateway.md)另存分鐘採樣之間的中斷。Web 審查同批重送只寫一次。六組實驗、未完成項目及實測收據見[版本驗收表](docs/roadmap-075.md)。

**v0.74.0**　[組裝紀錄](docs/agent-assembly.md)可回查每一輪實際提供、請求、啟動與驗收的工具。另有[兩種進階工具的四組對照](docs/tool-quality.md)。

**v0.73.0**　Web 與 VS Code 共用程式碼圍欄辨識，逐字複製保留換行。參考[合成操作](docs/client-ports.md)與[第三稿重播](docs/local-subagent.md)。

**v0.72.0**　[補救對照](docs/model-rescue.md)重播七個歷史失敗。把重試、縮小修改與另一模型分開評分，留下每個選項的新增交付、耗時及缺失用量。

**v0.71.0**　在收件匣看 Glimmer 和 Inkling 的選題額度與工作狀態，逐輪核對行為測試、人工審查與整合。參考[自主工作者](docs/local-subagent.md)、[校準收據](docs/model-calibration.md)與[六階段實驗](docs/roadmap-075.md)。

**v0.70.0**　[輸出恢復與路由容量](docs/context-compaction.md)會辨認回覆中斷、工具參數不完整與可用額度不足。Web 和 VS Code 可展開單次上限，查看最近一次重試。用 `gateway capacity` 分辨服務視窗、回覆預留和單次上限。[固定與自適應實測](docs/agent-arena.md)分開統計修改通過與完整交付。

**v0.69.0**　輸入列的「Glimmer 進度」可直接查看最後一次工具呼叫與驗證。三種視窗所需點擊從 3／4／4 降到 1／1／1，關閉後保留草稿。[操作量測與三份候選的驗收](docs/tool-quality.md)記錄了實際改善和未採用的原因。部署前請核對[原生推論條件](docs/local-inference.md)。

**原生模型對照**　同一個 Inkling-2 Mini 上，Scrapyard 首輪 29/36、Pi 33/36、OpenCode 31/36。由維護者指定 Glimmer 在乾淨工作樹重做，補回 7 次，兩階段共用 394,881 token。首輪分數保留。[逐筆驗收、重跑方法與成本](docs/agent-arena.md)涵蓋兩個模型的配對測試。

**本機 Agent 對照**　[實測、題庫與重跑方法](docs/agent-arena.md)比較 Scrapyard、Pi、OpenCode 在同一私網模型上的交付結果。用 `npm run eval:arena -- --score docs/evidence/arena-v0.68.0.jsonl` 離線重算成功率、失敗及每件成本。

**追蹤 Glimmer**　搭配已設定的自主工作者，在 Orca Web 和手機開啟 `/orca?view=glimmer`，或選「收件匣 → Glimmer」。VS Code 點狀態列的 Glimmer。各端顯示同一輪的角色、工具、用量、失敗與驗證進度。新紀錄可按模型請求逐步查看。一般對話的子代理仍在「Agent 執行紀錄」。

[中文部署手冊](docs/deployment.zh-TW.md)涵蓋安裝、配對、反向代理、備份及回復。[工具與交付實測](docs/tool-quality.md)列出適用語言、量測方式及未解的案例。

**v0.66.1**　[長任務與多目標](docs/long-running.md)涵蓋重啟續跑、未完成寫入隔離、目標期限和專職驗證。組裝圖、配方與流程會讀取專案實際角色。服務可長期待命，有核准的可執行工作時才派工。

**v0.66.0**　[輸入精煉](docs/input-refinement.md)在計量前辨認重複技能、檔案、日誌、交接與證據。可用專案設定選擇處理來源，並從模型實際收到的請求驗證成效。[Orca 整合表](docs/orca.md)列出瀏覽器、桌面與原生對話的權限和重送行為。

**v0.65.1 · [讓 Agent 找對檔案](docs/search-scope.md)**　`src/**/index.ts` 包含直屬與多層檔案，排除 `src2`。文字、AST 與混合搜尋都能指定含 `[id]`、`(group)` 或 `a+b` 的路徑。搜尋摘要保留完整 emoji，符號行號與 TypeScript 對齊。

**v0.65.0 · [Gateway 常駐與重啟恢復](docs/gateway.md)**　關掉 Web 或 VS Code，Server 仍能執行已核准的工作。程序中斷後會核對 Git 與 SQLite，已完成的提交不重做，無法確認的寫入先交給人審查。用 `scrapyard gateway doctor` 區分服務、排程及模型狀態。[故障注入結果](releases/v0.65.0.md)

**v0.64.1 · [把 Scrapyard 當作本機執行代理](docs/local-subagent.md)**　同一組九題，原版通過一題，單套 Glimmer 的修改通過三題，補上搜尋、格式檢查、結構審查和診斷後九題全過。附可重跑的測例、失敗紀錄與用量。

**v0.64.0 · [Scrapyard 如何改進自己？](docs/self-improvement-0.64.md)**　Glimmer 在隔離工作樹修復分支重名問題。四次候選都通過，沒有新策略達到跨任務沿用門檻。從「工作詳情 → 任務看板」查看比較，或在 VS Code 執行 `Scrapyard: Show Harness² Comparison`。

[![受監督的 RSI，從失敗測試、計畫、Harness² 比較到人工挑選提交](docs/images/scrapyard-rsi.png)](docs/images/scrapyard-rsi.png)

[下載 16:9 PNG](docs/images/scrapyard-rsi.png) · [SVG 原稿](docs/images/scrapyard-rsi.svg) · [本機比較操作](docs/harness2.md) · [逐輪驗收](docs/evidence/self-improvement-v0.64.0.json)

**v0.63.0 · [思考強度與預留](docs/context-compaction.md) · [模型與工具的網路界線](docs/local-inference.md)**　在一般對話或任務看板選擇強度。伺服器依有效用量調整下一步預留，llama.cpp 另指定推理上限。[Glimmer 實測](docs/failure-evidence.md)留下關閉推理仍輸出的修正證據。模型限本機與私有網路，移除外部 Agent CLI 轉接與 SystemOne 評議。升級前請檢查外掛目錄及 Linux 命名空間。

**v0.62.0 · [上下文視窗規劃器](docs/context-compaction.md)**　先保留輸出空間，再依讀檔、寫入或審查階段分配單次上限。可在「任務看板 → 上下文」查看預算與限制原因。Inkling-2 Mini 同種子六題從 5 題通過到 6 題通過，另有三題變慢。查看[逐題耗用與限制](docs/failure-evidence.md)。

**v0.61.1 · [Inkling-2 Mini 實測與審查修正](docs/failure-evidence.md)**　小型修改先讓 Verifier 看實際差異，缺少資料時才申請查驗。分開計算寫對、完成交付、工具遭拒和 token 用量。

**v0.61.0 · [Orca Web 工作台](docs/orca.md)**　從聊天開始，決定後再加入專案。在同一個工作台搜尋對話、組裝 Agent、核准計畫、補上派工指引和檢視 diff。手機與桌面使用同一個對話 ID。已安裝獨立模組的主機從首頁進入 Orca，輕量版保留在 `/workspaces`。

[![Orca 工作台並排呈現對話核准與工作流程](docs/images/orca-web-61.png)](docs/orca.md)

**v0.60.0 · [Orca 原生對話](docs/orca.md)**　在 Orca 先聊天，再用 `#project 目標` 綁定獲准的儲存庫。審核計畫後從原對話送出 `#run`，用 `#status` 查進度。[Luna 實測與重跑方法](docs/orca-luna.md)

**v0.59.0 · [Orca 桌面唯讀面板](docs/orca.md)**　在 Orca 查看未封存專案的進度與待核准數，點任務回到原對話。配對 24 小時有效，執行與核准留在 Harness。

**v0.58.0 · [計畫版本、復原與用量實測](docs/self-improvement-0.58.md)**　核准或退回只作用於所見版本。修復千筆事件後恢復舊補丁、寫入後檢查點失敗與模型耗用漏記。調整外掛的驗收文字判斷，超長等待及無法序列化的內容採保守處理。

**v0.57.0 · [依角色與任務組裝 Agent，核對外掛啟動條件](docs/plugin-activation.md)**　在工作區的 Agent 配方依角色和任務限制外掛，或在除錯時加入角色可用的本機唯讀歷史與搜尋。組裝圖分開顯示預覽、最近送模的工具與實際呼叫結果。Web、VS Code 共用配方差異。技能探索延後讀取正文，聊天、規劃和執行尊重供應者限流等待。

**v0.56.0 · [先聊天，再把原對話轉為專案](docs/chat-to-project.md)**　一般對話完成一輪問答後，按「轉為專案」加入現有專案、用既有儲存庫成立專案，或在 Harness 主機建立新 Git 儲存庫。可從對話挑選內容，核對工作目標與驗收條件。原對話 ID、歷史和草稿保留。VS Code 的「轉為專案」命令會開啟同一段對話的 Web 確認畫面。

**v0.55.1 · [修復小螢幕核准時需求被捲走](docs/workspace-desk.md)**　手機審閱使用實測輸入區高度。320 × 680 的單步範例可同時看到完整需求與核准操作。

**v0.55.0 · [手機審閱計畫與跨裝置交接](docs/workspace-desk.md)**　手機同屏審閱需求與核准，流程與驗證之間可保留草稿。Web 和 VS Code 使用同一套對話標題。

[![Scrapyard 的桌面工作區，左側是收件匣與專案，中間審閱計畫，右側預排節點指引](docs/images/desk-55-desk.png)](docs/workspace-desk.md)

| 想做的事                         | 從哪裡開始                                                            |
| -------------------------------- | --------------------------------------------------------------------- |
| 先處理等待核准和受阻工作         | 側欄「收件匣」，選「快速規劃」可對一組儲存庫送出規劃                  |
| 把多個儲存庫組成一個產品         | [專案](docs/project-model.md) → 新增工作項目，訂定交付順序和驗收條件  |
| 加入本機資料夾或 GitHub 儲存庫   | 輸入框「⋯」→ [儲存庫管理](docs/project-sources.md) → 新增儲存庫       |
| 審閱計畫、給下一步指引、核對測試 | [工作詳情](docs/workspace-desk.md) → 流程、看板、變更或驗證           |
| 追查工具屬於哪個外掛，誰可以用   | [工作區設定](docs/images/desk-55-settings.png) → 搜尋能力、工具或角色 |

[手機核准](docs/images/desk-55-mobile.png) · [手機預排指引](docs/images/desk-55-flow-mobile.png) · [淺色模式](docs/images/desk-55-light.png) · [VS Code 安裝與配對](docs/connect.md)

<details>
<summary>v0.51 至 v0.54 工作區變更</summary>

**v0.54.0 · [搜尋工具所屬的外掛與角色](docs/workspace-desk.md)**　同一份已授權目錄支援五類能力搜尋，設定依組裝、權限與偏好分組。

**v0.53.0 · [在工作詳情核對流程與驗證紀錄](docs/workspace-desk.md)**　將四種工作檢視集中到一個面板，核對預期條件與已執行的基準檢查。

**v0.52.0 · [在需求旁審閱計畫](docs/workspace-desk.md)**　計畫核准回到對話內，保留真實訊息、分支操作和個別工具授權。

**v0.51.0 · [分開收件匣、專案與儲存庫](docs/workspace-desk.md)**　側欄直達跨庫專案與收件匣，來源管理另有入口。

</details>

**v0.50.0 · [專案工作總覽與交付追蹤](docs/project-model.md)**　從任務中心搜尋跨庫工作、查看交付進度，直接前往對話、流程與變更。GitHub App 連結、Agent 配方和環境驗證集中在同一項工作。

[![專案工作列出三個儲存庫，API 的基準測試通過，Web 正在等待前置交付](docs/images/project-work-board.png)](docs/project-model.md)

[GitHub App 安裝與授權](docs/project-model.md#github-app-工作連結) · [手機版畫面](docs/images/project-work-mobile.png) · [專案與對話的關係](docs/project-model.md)

<details>
<summary>v0.43.1 至 v0.49.0 的功能與限制</summary>

**v0.49.0 · [讓工作選擇 Agent 配方與執行策略](docs/project-model.md)**　每庫可在計畫核准前預覽配方、角色工具數與主機路由，選擇執行和驗證方式。

**v0.48.0 · [GitHub App 工作連結](docs/project-model.md)**　完成安裝後，已配對瀏覽器可連結 GitHub App，預覽指定 Issue 或 PR，確認後將連結與狀態附在工作項目。

**v0.47.0 · [跨庫交付與整體驗收](docs/project-model.md)**　可指定先交付的儲存庫。其餘庫在收到人工確認的摘要後各自規劃，最後按版本整體驗收。

**v0.46.0 · [多庫工作範圍與本機比對](docs/project-model.md)**　每庫可選擇僅供比對，並在 VS Code 直接對照本機檔案和 checkpoint。

**v0.45.0 · [可重建的驗證環境](docs/project-model.md)**　工作項目可按儲存庫保存多版驗證設定與結果。已用內建範例在兩個全新斷網容器實測兩種流程。

**v0.44.0 · [專案與工作項目](docs/project-model.md)**　從任務中心開啟「專案工作」，保存跨儲存庫的共同目標與驗收。工作階段保留各自的對話與核准，IDE 可見專案名和工作編號。

**v0.43.1 · [複製與派工核准](docs/workspace-desk.md)**　看板複製工作樹後，副本需重新核准。任務中心依相依與暫緩顯示可執行步驟。新建的溫度練習含建置檢查。

</details>

在 Web 配對頁點「下載 VS Code 擴充套件」，到使用 Scrapyard 的 VS Code 視窗執行 **Extensions: Install from VSIX…**。用 Remote SSH 時，請確認安裝在實際執行擴充套件的主機。展開「安裝與連線」比對版本，依提示重新載入編輯器並核准自己的配對碼。

[第一次連線與 HTTPS](docs/connect.md) · [發版與部署核對](CONTRIBUTING.md#開發告一段落就發版) · [開發進度與交接](memory-bank/activeContext.md)

## [v0.43.0](releases/v0.43.0.md) · 從資料夾到 GitHub

在「⋯ → 儲存庫管理 → 新增儲存庫」建立溫度換算測試庫、選擇本機資料夾，或直接複製 GitHub 專案。完成後從該列按「匯出」，選 HEAD 或 ACT 對話的 checkpoint，核對檔案，再發布到新的私人或公開儲存庫。

[![測試、本機和 GitHub 三種來源並列](docs/images/project-source-repos.png)](docs/project-sources.md)

[選擇來源、連線與匯出](docs/project-sources.md) · [建立環境與多庫同步](docs/project-workspaces.md)

## [v0.42.0](releases/v0.42.0.md) · 在對話旁處理工作

在桌面打開流程、看板或變更時，對話和輸入框可以留在畫面上。按 **Ctrl / ⌘ + K**，輸入節點名稱、MCP、技能或執行紀錄，就能直達該處。手機底列可直接開「流程」。需要同樣的步驟時，按「重用流程」，新工作區會等你重新核准。

[![對話與購物車折扣計畫並排，右側正在編輯第二個節點的指引](docs/images/workspace-desk.png)](docs/workspace-desk.md)

[桌面、手機與快捷鍵操作](docs/workspace-desk.md) · [重用流程與分支的差異](docs/workspace-desk.md#重用流程)

## [v0.41.0](releases/v0.41.0.md) · 在流程圖上預排指引

Agent 排好路線後，選一個還沒開始的步驟，指定要提醒誰。可以只在圖上留註，或把指引交給該節點的 Coder、Explorer、Verifier。需要等你確認時，按 **暫緩派工**。其他獨立工作仍能繼續。VS Code 的 **Scrapyard: Workflow** 也能加入指引。

下圖中，「實作折扣計算」已暫緩，「準備測試資料」只需等待規則確認。等兩邊完成，最後一步才會開始。[看操作、Agent 交接和重試規則](docs/workflow.md)

[![四步折扣計畫，第二步暫緩並附上給 Coder 的指引](docs/images/workflow.png)](docs/workflow.md)

## [v0.35.0](releases/v0.35.0.md) · Agent 配方

在 Web 的「工作區設定 → Agent 配方」把常用的外掛、閱讀與編輯偏好存成專案配方。換一個對話，在 Web 選取配方，或在 VS Code 執行 **Scrapyard: Agent Recipes** 比較角色工具，確認後只改目前的對話。[操作步驟、手機畫面與後續規劃](docs/agent-builder.md)

[![同一專案重用配方，套用前列出 coder 將少掉的五項工具](docs/images/agent-builder.png)](docs/agent-builder.md)

## [v0.34.0](releases/v0.34.0.md) · Agent 組裝圖

**一個 Agent 是角色、核心管線與外掛的組合。** 在 Web 側欄點「Agent 組裝圖」，選角色、輸入任務，查看哪個外掛提供工具、路由預選了哪些、實際執行中又留下了什麼。從任一可切換外掛進「移除試驗」，先算出少了哪些工具，再決定是否調整這個對話。

[![由外掛註冊表自動生成 coder 組裝圖，顯示搜尋外掛的工具歸屬和配對試驗](docs/images/agent-assembly.png)](docs/agent-assembly.md)

內建目錄有 13 個外掛、6 個角色定義、36 項註冊工具。重跑 `npm run eval:assembly`，在三道定位題中，逐檔讀取與使用搜尋各答對 3 題，工具呼叫從 6 次降為 3 次。這是固定程式搭配真實工具的離線試驗。[圖解、手機版與限制](docs/agent-assembly.md)

| 版本                                                      | 可以重做的操作                                             |
| --------------------------------------------------------- | ---------------------------------------------------------- |
| [0.28](releases/v0.28.0.md) · [0.29](releases/v0.29.0.md) | 先讀摘要、按需回查，批次縮減舊觀察並查看快取樣本           |
| [0.30](releases/v0.30.0.md) · [0.31](releases/v0.31.0.md) | 釘選同一對話舊問答，自適應調整細節，測試精簡工具與整檔提案 |
| [0.32](releases/v0.32.0.md) · [0.33](releases/v0.33.0.md) | 在實驗室比較移除效果，追蹤角色策略、工具失敗及過期租約復原 |
| [0.34](releases/v0.34.0.md)                               | 從自動產生的組裝圖切換角色、查看執行證據及管理外掛工具     |

[上下文與記憶策略](docs/dynamic-context.md) · [外掛來源與回歸契約](references/README.md)

**[v0.27.0](releases/v0.27.0.md) 能看見一段記憶從哪裡來，也能試出壓縮時漏了什麼。** 從「分支導覽」回看來源對話及引文。在「任務看板 → 上下文」選擇壓縮偏好、啟用背景覆核、比較估算與模型回報。

![分支導覽與來源對話的需求、決策及事實](docs/images/context-tree.png)

| 版本                        | 能做的事                                                 |
| --------------------------- | -------------------------------------------------------- |
| [0.24](releases/v0.24.0.md) | 分支保留早期問答的原句、角色和事件編號，逐代受分支點限制 |
| [0.25](releases/v0.25.0.md) | 調整單一對話的保留量，取消尚未執行的壓縮，還原預設       |
| [0.26](releases/v0.26.0.md) | 讓模型在背景挑選及核對讀檔引文，追蹤採用次數與額外用量   |
| [0.27](releases/v0.27.0.md) | 瀏覽分支、停用與恢復來源摘要、對照分詞計數並重跑盲測     |

[三題 Codex 盲測](docs/failure-evidence.md#v0270-回查盲測)刻意把數字藏在檔案中段。只看壓縮文字時，三題都漏了上限。另三個獨立子代理可以自行查證後，三題都答對。這組小實驗檢查特定失敗模式，尚無法推論整體程式設計能力或其他模型表現。

**v0.23.0 加入[分層壓縮與證據回查](docs/context-compaction.md)。** 工具回應太長時，Agent 可以從同一次執行的安全索引查回當時的原文，即使檔案已經改過。到「任務看板 → 上下文」查看估計用量，或輸入 `/compact`。七次讀檔的[離線對照](docs/failure-evidence.md#v0220-壓縮後遺失早期限制)保留了第一份檔案的要求，送出的請求字元數減少 68.41%。

![上下文看板的範例用量與證據筆數](docs/images/context-panel.png)

**v0.22.0 加入[附件與跨裝置草稿](docs/client-ports.md#附件與跨裝置草稿)。** 拖入程式碼、預覽內容，再連同提問送出。在輸入區按「草稿」，可以手動把文字存到同一台 Harness，換裝置後再接著寫。已配對的瀏覽器都能讀取已存草稿。圖片要先啟用相容模型。

![Scrapyard 工作區，左邊整理對話，頂端切換看板與變更，輸入區可預覽附件及開啟草稿](docs/images/chat-attachments.png)

**v0.21.0 加入[訊息分支](docs/client-ports.md#訊息分支)。** 編輯提問、重新生成或從指定回答繼續，都會保留原對話和專案狀態。

**v0.20.0 加入[跨端對話整理](docs/client-ports.md#整理對話)。** 在 Web 點「⋯」，或在 VS Code 對話列按右鍵，就能更名、封存或還原對話。待核准的項目仍能找到。

**v0.19.0 加入 [Web 工作區設定](docs/workspace-settings.md)和側邊提問。** 從對話清單按「工作區設定」，選擇專案對話即可切換選用工具與 MCP、加入技能、看 Hooks 和預覽角色。輸入 `/btw` 可接續 Web 或 VS Code 的獨立側問。[HF 功能盤點與下一批驗收](docs/web-feature-inventory.md)逐項列出還沒接通的操作。

**v0.18.0 加入[隔離驗證](docs/project-workspaces.md#隔離驗證)與[程式練習實測](docs/agent-exercises.md)。** 在 Web 核對 commit，透過斷網容器安裝、建置與測試 npm 專案。六題 TypeScript 練習用同一模型對照直接作答和 Scrapyard ACT，另以原答案重播工具流程。

**v0.17.1 修正[重複影子重播](docs/failure-evidence.md)。** 背景程序等到主工作樹有成功補丁才建立提案。證據和設定相同時，已驗證的提案不會每小時重跑。長任務超過 1,000 筆事件後仍可取證。

**v0.17.0 加入[外掛與角色檢查](docs/agent-plugin-audit.md)。** VS Code 執行 **Scrapyard: Inspect Agent Plugins**，輸入任務預覽各角色能用、選中和受阻的工具。Explorer 可以搜尋 MCP 目錄，子目標遇到缺少或角色錯誤的驗證員會停止並留下紀錄。

**v0.16.0 支援[從 Web 安裝 VS Code 用戶端](docs/connect.md)。** 打開配對頁即可下載擴充套件，安裝後按「用 VS Code 連線」，再核准自己的瀏覽器。多 repo 群組可以[固定開工版本](docs/project-workspaces.md#固定環境範本)，任務中心可逐庫帶入建置與驗證步驟。

**v0.15.0 加入 [跨專案任務中心](docs/platform.md)。** 在 HF 聊天側欄開啟「任務中心」，一次對多個 repo 提出目標。關閉分頁後，Server 繼續規劃。回到 Web 或 VS Code，先處理等待核准和受阻的工作。

**v0.14.0 加入 [專案管理與環境建置](docs/project-workspaces.md)。** 從輸入框旁的「專案管理」檢查環境、產生專案設定，或將多個 repo 存成群組。同步後可以從各自的上游版本開工，保留原目錄和既有對話。

**[Harness² 任務比較](docs/harness2.md)** 在已核准的 ACT 工作階段輸入 `/harness2 sequential 1`，或在 VS Code 選擇 **Scrapyard: Run Harness² (ACT)**。每個任務會實際執行 4 次。合成結果通過驗證後才寫回，有對照證據的策略會保留給後續任務。平常沿用原本的執行模式。

[真實模型測試與失敗重播](docs/failure-evidence.md) · [離線回歸案例](packages/server/tests/failure-evidence.test.ts)

Scrapyard is a local-first TypeScript harness for coding agents. Start a conversation on
the Web, continue in VS Code and review a patch on your phone. The server keeps the
session running when you close every client.

[安裝與啟動](#quick-start) · [多 repo 工作流程](docs/project-workspaces.md) · [VS Code 側聊](#side-chat) · [運作架構](#architecture) · [來源與移植](#upstream-projects) · [外掛盤點](docs/agent-plugin-audit.md) · [下載 VSIX 與版本紀錄](https://github.com/u9401066/scrapyard-harness/releases/latest)

![桌面版在同一個 checkpoint 勾選 README 和說明檔的兩則評論，準備送給 agent](docs/images/desktop-review.png)

同一個 checkpoint 裡的兩個檔案各缺一段說明。勾選兩則評論，一次送給 agent。每一則都保留路徑、版本與行號，後續修改能對回原始差異。

## Quick start

需要 Node.js 24 或 22.17 以上、npm 11、Git，以及一個可連線的 OpenAI 相容模型端點。以下範例假設本機模型在 `127.0.0.1:8081`，實體模型 ID 為 `local-model`。請以經核准的原生入口及 `/v1/models` 中的完整名稱替換。實際內容會送往該服務，請先查看[推論界線](docs/local-inference.md)。

```sh
git clone https://github.com/u9401066/scrapyard-harness.git
cd scrapyard-harness
npm ci
npm run build
mkdir -p repos data
git clone --no-local . repos/scrapyard-harness

SCRAPYARD_REPOSITORY_ROOT="$PWD/repos" \
SCRAPYARD_DATA_DIR="$PWD/data" \
SCRAPYARD_MODEL_PROVIDER=openai \
SCRAPYARD_MODEL_BASE_URL=http://127.0.0.1:8081/v1 \
SCRAPYARD_MODEL_NAME=local-model \
SCRAPYARD_WEB_URL=http://127.0.0.1:3080 \
npm start
```

在同一目錄的第二個終端機執行 `npm run start:web`，開啟 [Web 工作區](http://127.0.0.1:3080/)。在 VS Code 用 **Install from VSIX…** 安裝 [Release 附件](https://github.com/u9401066/scrapyard-harness/releases/latest)，從活動列選擇 **Scrapyard**。首次配對時核對瀏覽器顯示的代碼。連到其他主機時使用 **Scrapyard: Connect to Harness**。

| 我想做的事             | 從哪裡開始                                  | 完成時能看到什麼                           |
| ---------------------- | ------------------------------------------- | ------------------------------------------ |
| 先問問題，稍後才選專案 | Web 或 VS Code 新對話                       | 加入儲存庫後沿用同一個對話 ID              |
| 讓 agent 改程式        | 選擇專案，提出目標並檢閱 Plan               | 核准後進入 Act，從任務進度追蹤執行與驗證   |
| 追問回覆中的一段話     | VS Code 選取回覆，右鍵開啟側聊              | 旁邊出現獨立問答，主對話仍可繼續           |
| 用手機審查變更         | Web 的「程式碼變更」                        | 從檔案清單切換差異，選取行號，整理多則評論 |
| 查看或復原舊版本       | VS Code 的變更檢視與 **Restore Checkpoint** | 比對指定版本。還原會新增事件，原始紀錄保留 |

伺服器預設在 [本機 8080](http://127.0.0.1:8080/monitor)，IDE 透過 `/v1/ws` 連線。對外提供服務前，請先設定 API 權杖與 TLS。詳見 [Web 部署與配對](apps/chat-ui/README.md)、[模型設定](#local-development) 和 [IDE 安裝](#install-the-vs-code-client)。

## 從聊天到跨專案任務

![任務中心依序顯示待核准、受阻、進行中與已完成的工作，並可開啟對話、看板和變更](docs/images/hub.png)

在 Web 選 **收件匣 → 快速規劃**，指定單一 repo 或已儲存的群組，核對各自的 commit 後送出。每一列代表獨立的工作階段，按「檢視核准」才會回到原對話檢查計畫。VS Code 用 **Scrapyard: Task Center (任務中心)** 選取同一筆工作。

[Web、Client、Server 的分工與手機操作](docs/platform.md) · [開啟本機收件匣](http://127.0.0.1:3080/workspaces?view=tasks)

## 一起管理多個 repo

![專案管理中勾選三個儲存庫，顯示分支、上游差距及未提交的修改](docs/images/projects-fetched.png)

圖中「商城開發」的三個 repo 都已抓取上游。`store-api` 的本機分支仍落後一個提交，`storefront` 的未提交修改還在。選「已抓取上游」再按「開啟 3 個專案」，即可從各自的上游版本建立三份隔離工作樹。對話、核准和 checkpoint 分開保存。

第一次使用請看[伺服器建置、加入專案與同步範例](docs/project-workspaces.md)。已經有一個專案時，輸入框下方的快速加入仍可使用。

## Workspace settings

![選擇專案對話後可展開外掛並管理程式碼搜尋工具](docs/images/workspace-plugins.png)

開關只影響指定對話。全域安裝、模型路由及 Hook 命令由伺服器或專案維護。參閱[分頁說明與角色預覽](docs/workspace-settings.md)。

## Side Chat

Web 可從輸入區開啟「側邊提問」，與 VS Code 共用同一主對話下的側問紀錄。選擇「插入主草稿」可先編輯答案再送出。以下以 VS Code 的選取操作為例。

主對話正在改登入流程，你想知道驗證信期限的理由。選取一段回覆，右鍵按 **在側邊對話中提問**，或直接輸入 `/btw 為什麼要分開設定這兩個時間？`。前者以選取的回合為準，後者從最新可見訊息開始。原本的工作可以繼續。

<table>
  <thead><tr><th width="64%">VS Code · 側邊對話</th><th width="36%">手機 Web · 審查</th></tr></thead>
  <tbody>
    <tr>
      <td valign="top"><img src="docs/images/side-chat.png" width="520" alt="側聊顯示選取片段、獨立問答、帶回主對話草稿按鈕與下一個問題" /></td>
      <td valign="top"><img src="docs/images/mobile-review.png" width="275" alt="手機版檔案選擇器、跨檔評論與底部導覽列" /></td>
    </tr>
    <tr>
      <td>回答可以附加到原本的草稿。你檢查後再送出。</td>
      <td>同一組審查評論也能在窄螢幕上逐項選取。</td>
    </tr>
  </tbody>
</table>

以上畫面使用示範資料。Web 畫面來自桌面與手機尺寸的 Chromium，側聊來自模擬 VS Code 主機載入的 Scrapyard Webview。

- 用 **側邊提問** 或 **Scrapyard: New Side Chat** 開啟並排編輯器。首次問答完成後，展開主對話就能重開側聊。
- 側聊由 Harness 的對話模型解說。它會讀取截至來源回合的有限上下文，後續主對話與工具權限各自隔離。側聊內的 `/act` 只當作文字。
- **帶回主對話草稿** 會保留原稿並附加答案。只有你送出後，主對話才能看到它。詳見[操作、資料保存與限制](packages/vscode-client/README.md#side-chat)。

## Architecture

![Web 與 VS Code 共用對話。Harness 保存事件，核准後在獨立 worktree 執行並驗證。唯讀側聊只回傳草稿文字。](docs/images/architecture.svg)

| 元件                      | 責任                                                          | 可核對的依據                                                                                                              |
| ------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Web 與 VS Code            | 共用對話 ID、狀態標籤與程式碼標題，透過 SSE 或 WebSocket 同步 | [共用客戶端](packages/client) · [Zod 協定](packages/protocol)                                                             |
| Harness Server            | 管理計畫、任務、核准與重連，將事件寫進 SQLite WAL             | [工作流程](packages/server/src/workflow) · [事件儲存](packages/server/src/store)                                          |
| Kernel 與 DSH 外掛        | 依角色限制可用工具，將搜尋、修改、終端機與診斷分開            | [Kernel](packages/kernel) · [Agent Plugins](packages/plugins)                                                             |
| Explorer、Coder、Verifier | 探索、在隔離工作樹修改、驗證候選差異                          | [排程器](packages/server/src/agents/multi-agent.ts) · [執行保證](#deterministic-guarantees)                               |
| Side Chat                 | 從來源訊息建立唯讀分支，問答另存 SQLite，沿用伺服器的存取權   | [伺服器測試](packages/server/tests/side-chat.test.ts) · [Webview 測試](packages/vscode-client/tests/side-webview.test.ts) |

## Upstream projects

**每搬進一個開源零件，就留下五件東西。** 上游更新時，先確認原本能完成的操作還做得到。缺少的功能要有驗收條件，補回來後留下可重跑的測試。

| 紀錄     | 要能回答的問題                                   | 以任務看板為例                                                                                                  |
| -------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| 來源     | 取自哪一版？授權與取用範圍是什麼？               | 參考 Vibe Kanban 的看板操作，固定上游 commit，獨立實作                                                          |
| 契約     | 誰提供什麼輸入？有權取得哪些結果或觸發哪些操作？ | 伺服器提供任務狀態。使用者在 Act 才能要求重試                                                                   |
| 能力清單 | 上游有哪些相關操作？本地保留哪些？               | 從受阻提示開啟看板、讀取失敗原因、重試後看到結果                                                                |
| 缺口清單 | 哪些還不能做？怎樣才算補齊？                     | 尚無拖曳改派。新增時須檢查相依任務，拒絕操作後仍顯示原狀態                                                      |
| 回歸測試 | 哪個案例可以重現這項行為？                       | [`board.retry`](apps/chat-ui/src/lib/components/PortFlows.svelte.test.ts) 在 Chromium 驗證 Plan、Act 及重試結果 |

執行 `npm run ports:check -- --list` 可從[來源清單](references/upstreams.yaml)查到每項能力、實作位置、測試檔及待補缺口。[登記方式](references/README.md)涵蓋來源更新與缺口結案。[客戶端對照表](docs/client-ports.md)另列跨裝置、錯誤處理和實機限制。

| 專案                                                                                                      | 取用方式                           | Scrapyard 的改動                                                                              |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------- |
| [Hugging Face Chat UI](https://github.com/huggingface/chat-ui)                                            | Apache-2.0 原始碼整合              | 在 [apps/chat-ui](apps/chat-ui/NOTICE.scrapyard) 保留上游聊天介面，接上工作區、配對與事件     |
| [Orca](https://github.com/stablyai/orca)                                                                  | 挑選 MIT 手機程式碼並改寫為 Svelte | [逐檔來源與授權](apps/chat-ui/src/lib/orca-mobile/README.md) 涵蓋導覽、手勢、鍵盤與檔案選擇器 |
| [TOON](https://github.com/toon-format/toon)                                                               | 使用官方 MIT SDK                   | [內部 agent 外掛](plugins/scrapyard-toon) 負責結構化交接，原生工具參數與事件維持原格式        |
| [Copilot Chat](https://code.visualstudio.com/docs/agents/run/sessions/manage-sessions#ask-side-questions) | 參考操作流程，獨立實作             | [VS Code 擴充套件](packages/vscode-client) 使用穩定版 API，自行處理對話、並排提問與任務進度   |
| [Agent Orchestrator](https://github.com/OrchestratorInc/agent-orchestrator)                               | 參考操作流程，獨立實作             | [任務中心](docs/platform.md) 彙整各工作樹狀態，讓 Web 和 IDE 接手同一個任務                   |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban)                                                     | 參考操作流程，獨立實作             | 用 Harness 自己的任務與 checkpoint 呈現看板和差異                                             |

### 邊用邊補的開發方式

1. **挑零件**。對照[來源清單](references/upstreams.yaml)確認哪些檔案可移植，哪些只參考操作。先讓使用者能走完一次流程。
2. **補缺口**。遇到功能倒退，先加能重現問題的測試，再補 patch。提交前在本機跑 `npm run precommit`，自動選出核心 smoke 和受影響的測試。
3. **告一段落就發版**。可用功能升 minor，完成一批修正升 patch。用本機工具更新 main、附註 tag 和 GitHub Release。開發與發版預設只跑本機檢查，完整 CI 僅依使用者對本次變更的明確要求手動啟動。詳見[開發與發版條款](CONTRIBUTING.md)。

## Monorepo

```text
apps/chat-ui/        # SvelteKit chat, pairing, task board and checkpoint review
packages/
├── protocol/        # Zod contracts: sessions, tools, JSON-RPC, OpenAI, evolution
├── kernel/          # Pi-style deterministic agent loop (<300 LoC)
├── plugins/         # DSH scoped tool bus and plugin contract
├── client/          # Typed REST client + browser/VS Code JSON-RPC client
├── server/          # Stateful control plane and all execution backends
└── vscode-client/   # Thin VS Code node: LSP, native diff, patch/terminal approval

plugins/
├── scrapyard-core/              # Agent Plugins 1.0 Skills + MCP + paginated FS
├── scrapyard-toon/              # Internal agent handoffs and tool observations
├── scrapyard-code-hygiene/      # Silent formatter/linter and anti-cheat hooks
├── scrapyard-code-search/       # Repo map, search, graph, and symbol navigation
├── scrapyard-code-mutate/       # AST-scoped atomic fuzzy patch and AST rewrite
├── scrapyard-lsp-verify/        # Diagnostic delta and compiler refactors
├── scrapyard-structural-review/ # Agent-first entity diff and merge
├── scrapyard-smart-terminal/    # Finite exec, test parser, and persistent PTY
├── scrapyard-git-workflow/      # Git forensics, conventional commits, branch landing
├── scrapyard-github/            # Opt-in GitHub issue/PR context and approval-gated PRs
├── scrapyard-goal-mode/         # Living Multi-Goal specs, option groups, specialist verifiers
└── scrapyard-reasoning-assist/  # Live reasoning watchdog, hypothesis checkpoints, local critique
```

Server modules:

```text
http/          OpenAI-compatible SSE, Fastify API, WebSocket JSON-RPC + PubSub, DeltaBus, UI projection
acp/           Thin Agent Client Protocol (ACP) JSON-RPC bridge for ACP editors
approvals/     Bidirectional interactive approval gate (pause/resume on remote approval)
goals/         Living Multi-Goal service: concurrent sub-goals, option groups, parallel verifiers
reasoning/     Live reasoning-stream watchdog, checkpoints, and deterministic critique
workflow/      Plan/Act (with Repo Map context) and resume
agents/        Markdown agent registry + Explorer/Coder/Verifier scheduler
plugins/       filesystem/git/search/shell/LSP/MCP/goals/reasoning DSH implementations
git-workflow/  Session branch commits, history forensics, safe feature-branch landing
github/        Opt-in gh CLI adapter with explicit PR_PUSH_APPROVED gate
persistence/   24-hour lease scan, heartbeat, stale task recovery
model/         Incremental SSE streaming + per-role RoutedAgentModel + ModelHarnessProfiles
meta-harness.ts Trace metrics, proposal, shadow replay, verified apply
store/         SQLite WAL Event Store with transactional PubSub
```

## Agent plugin inventory

[外掛盤點與修補計畫](docs/agent-plugin-audit.md) 對照每個內建外掛的用途、測試、角色權限與已知缺口。加入外掛前，先核對[可攜式套件規格](docs/agent-plugin-compatibility.md)，再用盤點表內的指令確認 agent 能取得預期的工具。

## Internal agent messages

The built-in [scrapyard-toon plugin](plugins/scrapyard-toon) uses the
[official TOON SDK](https://github.com/toon-format/toon) to encode structured
inputs for Explorer, Coder and Verifier. A row of search results or skills
can share its column names with the other rows. Nested data may cost more
tokens. Native function arguments, verification replies and stored events
keep their existing contracts. See [format and limits](docs/agent-plugin-compatibility.md#internal-agent-messages).

## Implemented v0.9 traits

<details>
<summary>Expand the historical capability inventory and API details</summary>

- **Complete User Control Plane (`SessionControlService` + REST + WS RPC + Open WebUI + `/monitor`):**
  every common interactive coding-agent control works across all clients:
  - **`steer` & `queue`**: immediate mid-loop steering (`POST /steer`, `/steer`)
    vs. SQLite-backed non-interrupting FIFO follow-up prompt queue (`GET/POST/DELETE /queue`, `/queue`).
  - **`pause` / `continue` / `stop`**: cooperative pause at safe step boundaries
    without discarding progress (`POST /pause`, `/pause`), resume/continue
    draining pending tasks & queued prompts (`POST /continue`, `/continue`), and
    clean abort (`POST /stop` / `/cancel`, `/stop`).
  - **`thinking level` & `more thinking`**: dynamic per-session thinking control
    (`off | low | medium | high | max` via `POST /thinking`, `/think <level>`)
    mapping to `reasoning_effort` + `chat_template_kwargs.enable_thinking` and
    live watchdog budget, plus one-click **`More Thinking +`** (`POST /thinking/more`, `/more`)
    that steps up thinking level, adds `+8,000` chars budget, and injects a deep-analysis nudge.
  - **`Answer Now` (`立刻回答`)**: `POST /answer-now` (`/now` / `/answer`) cleanly
    interrupts an in-flight reasoning stream and forces an immediate final
    response with tools disabled using current evidence.
  - **`retry` & `ultracode` & `compact` & `undo`**: reset and re-run blocked
    tasks (`POST /retry`, `/retry`), full-power **UltraCode** mode
    (`POST /ultracode`, `/ultracode` → `thorough` + Best-of-N + `max` thinking +
    4 repair rounds), manual compaction (`POST /v1/sessions/:id/compact`, `/compact`),
    and one-command latest Shadow Git restore (`/undo`).
- **Real-Time Reasoning & Terminal Delta Streaming (`DeltaBus`):** incremental
  Web Streams SSE parsing extracts `delta.reasoning_content` / `delta.reasoning`
  and inline `<think>...</think>` blocks token-by-token, streaming
  `reasoning.delta`, `text.delta`, `terminal.delta` (live child stdout/stderr),
  and `reasoning.assist` directly over `/v1/ws` (`stream.delta`)
  and `/monitor` without bloating the SQLite Event Store.
- **Reasoning Assist Plugin (`scrapyard-reasoning-assist`):** dedicated thinking-stage
  plugin for open-weight/local 26B models with a zero-latency live reasoning
  watchdog (detecting circular n-gram loops, backtracking oscillation, and
  runaway token budgets with clean early-abort & steer recovery), durable
  `reasoning.checkpoint` hypothesis records and local `reasoning.critique` rules.
- **Opt-in user plugins & BM25 `mcp.search_tools`.** Set `SCRAPYARD_USER_PLUGIN_DIR`
  to load a reviewed directory in addition to built-in `plugins/`. Streamable HTTP
  MCP is restricted to loopback. Local stdio tools use a separate network namespace.
  Harness provides
  zero-dependency BM25 tool search (`mcp.search_tools`) so small models query
  90+ tool MCP servers (such as `nsforge-mcp`, `asset-aware-mcp`, and
  `pubmed-search-mcp`) on demand without blowing up KV-cache prefixes. See
  [examples/user-plugins/README.md](examples/user-plugins/README.md).
- **Living Multi-Goal Mode & Structured Goal Option Groups (`scrapyard-goal-mode`):**
  sessions support multiple concurrent, simplified sub-goal specs
  (`POST /v1/sessions/:id/goals`) plus structured batch option groups
  (`POST /v1/sessions/:id/goals/options`, `goals.propose_options`) with
  durable timeouts for unambiguous `recommended` choices. Changed scope or missing recommendations require human selection.
  Both users (`POST /v1/sessions/:id/goals/revise`) and autonomous agents
  (`goals.propose_revision`) can add, refine, or supersede sub-goals with
  immutable audit lineage (`GOAL_CREATED`, `GOAL_REVISED`, `GOAL_SUPERSEDED`).
  Verification (`POST /v1/sessions/:id/goals/verify`) dispatches each sub-goal
  in parallel to its assigned specialist verifier agent (`verifier`,
  `test-verifier`, `security-verifier`) and turns obsolete goals
  (`staleGoal: true`) into `GOAL_REVISION_PROPOSED` events.
- **Codex-style Interactive Approval Pause/Resume & Thread/Turn/Item UI stream:**
  `InteractiveApprovalGate` suspends mid-run sensitive operations
  (`APPROVAL_REQUESTED`) and resumes cleanly when approved or rejected via REST,
  WS JSON-RPC (`approval.respond`), or the `/monitor` console
  (`APPROVAL_RESOLVED`). All `/v1/ws` events also carry a normalized
  `Thread/Turn/Item` `ui` notification projection (`projectUiNotification`).
- **[Orca native chat via ACP v1](docs/orca.md)** supports `initialize`, `session/new`,
  `session/load`, `session/prompt`, `session/cancel` and `session/update` for text and
  plans. A dedicated device grant limits each connection to its own workspace
  conversations and optionally one project. Review plans and approve tools separately.
- **ZCode-style Model-Native Harness Profiles:** `RoutedAgentModel` supports
  per-route `harnessProfile` tuning (`maxTools`, `patchStyle`,
  `maxRepairRounds`, `outputBudget`, `compactionTriggerRatio`) so small and frontier models each
  receive their optimal tool budget, compaction threshold, and repair loop depth.
- **[Harness²](docs/harness2.md)** runs fresh reference, general, domain and
  composed candidates on the same snapshot. Verified outcomes feed an
  isolated, persistent strategy library.
- **Manifest tuning (`MetaHarness`)** tracks `passRate`,
  `cacheHitRate`, `repairAttempts`, `escalations`, `compactions`, and
  `averageTokensPerRun`; verified proposals written to `scrapyard.manifest.yaml`
  (`best_of_n`, `max_repair_rounds`, `max_parallel`, `execution_profile`,
  `compaction_trigger_ratio`) are actively loaded at runtime by
  `MultiAgentScheduler` on subsequent runs.
- **24/7 concurrent & fault-tolerant automation:** `ContinuousRunner` dispatches
  multiple ready sessions concurrently (`SCRAPYARD_MAX_CONCURRENT_SESSIONS`),
  recovers expired leases, runs TTL Disk GC for stale `COMPLETED`/`FAILED`
  worktrees & terminal logs (`WORKTREE_GC`), retries transient HTTP 429/5xx
  model errors with abortable exponential backoff, and continues independent
  ready tasks after ordinary failures. An unresolved write blocks its entire worktree until reviewed.
- **[Layered context compaction](docs/context-compaction.md)** preserves the stable task prefix,
  complete tool batches and active steering. It folds terminal formatting,
  indexes eligible evidence within the current run, and projects Git and verification
  state under a per-route budget. A confirmed context overflow can retry one
  smaller model request. Streaming, cancellation and tool approvals remain independent.
- **Pre-loop progressive ToolRouter & optional Reflex classifier:** keeps Coder
  to ≤8 core tools by default to protect small-model attention and KV-cache
  prefixes, activating `refactor`, `git-forensics`, `github`, `interactive-shell`,
  `goals`, or `mcp` capability bundles strictly before step 1.
- **Adaptive execution (Tier 1→2→3) & on-demand worktrees:** defaults to
  `SCRAPYARD_EXECUTION_PROFILE=adaptive` — Tier 1 runs directly in the session's
  single isolated worktree (zero extra `git worktree add`), Tier 2 performs
  closed-loop Verifier/Hook self-repair in the same worktree, and Tier 3
  automatically escalates (`ESCALATED`) to Explorer reconnaissance +
  multi-worktree Best-of-N + Entity Merge + optional `coder_strong` model route
  only when needed.
- **Atomic Session Forking, granular permissions & upgraded `/monitor`:**
  `POST /v1/sessions/:id/fork` atomically branches plan/tasks and exact Shadow
  Git state; `ToolPolicy` supports `allow`/`ask`/`deny` wildcard rules; the
  remote `/monitor` UI exposes Living Multi-Goals, Pending Interactive
  Approvals, Profile selection, Cancel, Fork, Land Branch, VS Code Sync, and
  Harness² execution and manifest Propose/Replay/Apply controls.
- **External certification benchmark ledger:** tracks
  [FrontierHarness Eval](https://github.com/frontier-harness-eval/eval) in
  `references/upstreams.yaml` as an external evaluation target (no benchmark
  tasks or upstream source are vendored).
- **OpenClaw-style persistence:** append-only events with instant PubSub push,
  steering queue, leases, heartbeat renewal, stale-run recovery, and continuous
  worker scans.
- **Claude Code/Cline workflow:** Plan/Act enforcement (with compact Repo Map
  injected into Plan generation), shared task board, `.scrapyard/agents/*.md`,
  parallel subagents, hooks, checkpoints, steering, and Memory Bank templates.
- **DSH:** one plugin bus with six scoped groups: filesystem, git, shell, LSP,
  MCP, and search.
- **Open WebUI:** `/v1/models`, `/v1/chat/completions`, `chat_id` binding, SSE
  chunks, `/plan`, `/act`, `/approve <planSeq>`, `/reject <planSeq>`, `/rollback`, and `/status`.
- **VS Code:** JSON-RPC attachment, task/steering controls, server-to-node
  diagnostics/references/hover, native `vscode.diff`, and modal approval for
  local patch/terminal operations.
- **Manifest evolution** uses trace metrics and replays successful session
  patches in a separate worktree. Applying a verified proposal requires
  explicit approval. It never pushes Git automatically.
- **Portable plugins:** `plugin.json`, `skills/*/SKILL.md`, and optional
  `mcp.json` are validated by the Agent Plugins 1.0 loader. Client-owned
  agents, prompts, tools, hooks, terminal, and LSP providers stay under
  `io.scrapyard.harness/`.
- **Project instructions and skills:** `.agents/skills/`,
  `.scrapyard/skills/`, and scoped `AGENTS.md` are loaded on demand without
  changing the stable system prefix.
- **Coding intelligence & file ops:** TypeScript Repo Map/graph, ripgrep,
  ast-grep, Orama hybrid search, TypeScript LanguageService, LSP, Git co-change,
  paginated `filesystem.read_file`, bounded `filesystem.list_dir`, and
  checkpointed `filesystem.move`.
- **Coding mutation, terminal & verification:** AST-scoped fuzzy `apply_patch`,
  `ast_rewrite`, diagnostic-delta checks, safe rename, quick fix, organize-import
  edits, and structured multi-framework test summary parsing (`testSummary`).
- **Git workflow & GitHub collaboration:** `scrapyard-git-workflow` provides
  `git.log`, `git.show`, `git.blame`, `git.branch_diff`, `git.commit`, safe
  feature-branch landing, and worktree cleanup. `scrapyard-github` (disabled by
  default via `SCRAPYARD_GITHUB_ENABLED=false`) provides `github.issue_read`,
  `github.pr_checks`, and `PR_PUSH_APPROVED`-gated `github.pr_create`.
- **Code hygiene:** Biome-first silent autofix after patch, residual-error
  delta filtering, and suppression/`--no-verify` anti-cheat gates.
- **Structural review:** Verifier receives compact TS/JS entity diffs; disjoint
  candidate edits can be three-way merged at entity boundaries.
- **Task Route:** REST/Open WebUI and VS Code consume one task DAG, dependency
  status, and agent-run evidence contract.

See [Spec v0.3 coverage](docs/spec-v0.3-coverage.md) for exact implementation
boundaries and non-goals.

</details>

## Requirements

- Node.js 24 (or Node.js 22.17+)
- Git
- npm 11
- Docker for `llama-server`/Compose deployment

## Local development

```sh
npm ci
git config core.hooksPath .githooks
```

Run `npm run smoke` for a quick check independent of the index. Stage
your changes and run `git hook run pre-commit` or commit normally. The hook
runs `npm run precommit` for core smoke tests and affected checks. Install
Chromium once with `npx playwright install chromium` for browser checks.
Publish [milestone and patch releases](CONTRIBUTING.md) locally when the
work is ready. Use local checks for all changes and releases. Run full CI only
when the user explicitly requests it for the current change.

Register repositories below a server-owned root:

```sh
mkdir -p repos data
git clone https://github.com/example/project.git repos/project
SCRAPYARD_REPOSITORY_ROOT="$PWD/repos" \
SCRAPYARD_DATA_DIR="$PWD/data" \
SCRAPYARD_MODEL_PROVIDER="openai" \
SCRAPYARD_MODEL_BASE_URL="http://127.0.0.1:8081/v1" \
SCRAPYARD_MODEL_NAME="<model-id>" \
npm run dev
```

For local `llama-server`, leave `SCRAPYARD_MODEL_PROVIDER=auto` (or `llama-cpp`) to enable `id_slot` + `cache_prompt` slot affinity. Set `SCRAPYARD_API_TOKEN` whenever binding to a non-loopback host (`0.0.0.0`).

Open `http://127.0.0.1:8080/monitor` for the built-in live remote monitor (sessions, connected VS Code nodes, task route DAG, live event stream, and one-click sync to VS Code).

### Run the server and Web Client with a LAN model

From the repository root, install and build once. To use this project as the
first registered repository, create a server-owned clone:

```sh
npm ci
npm run build
git clone --no-local . repos/scrapyard-harness
```

Set the model API base to the URL ending in `/v1`. Use an ID returned by
`GET /v1/models` on that upstream. For example, for a LAN host with an
`agent` model:

```sh
SCRAPYARD_REPOSITORY_ROOT="$PWD/repos" \
SCRAPYARD_DATA_DIR="$PWD/data" \
SCRAPYARD_MODEL_PROVIDER=openai \
SCRAPYARD_MODEL_BASE_URL=http://127.0.0.1:8081/v1 \
SCRAPYARD_MODEL_NAME=local-model \
npm start
```

Open `http://127.0.0.1:8080/monitor`, select the repository under **New Session**,
and click **Create**. Enter an objective and click **Plan** to send it to the model.

`GET /v1/models` treats Git repositories under that root as
`scrapyard/<repo_id> (remote)`. Repository IDs are path-safe; traversal and
symlink escape are rejected.

### Install the VS Code client

Run `npm run package:vsix` at the repository root. In the VS Code Extensions
view, choose **Install from VSIX…** and select the generated
`packages/vscode-client/dist/scrapyard-vscode-client-<version>.vsix`.
Open Scrapyard in the Activity Bar and select the conversation created in
the browser. The default WebSocket endpoint is `ws://127.0.0.1:8080/v1/ws`
on the extension host. For another server, run **Scrapyard: Connect to
Harness** once. The IDE remembers the endpoint and any required credential.

## Control flow

```sh
# Create a durable PLAN session.
curl -sS -X POST http://127.0.0.1:8080/v1/sessions \
  -H 'content-type: application/json' \
  -d '{"repoId":"project"}'

# Or use the Open WebUI-compatible endpoint.
curl -sS -X POST http://127.0.0.1:8080/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{
    "model":"scrapyard/project (remote)",
    "chat_id":"phone-session",
    "stream":true,
    "messages":[{"role":"user","content":"/plan Fix the failing test"}]
  }'
```

Review the latest task route before approving. Use the exact `planSeq` that came with the reviewed steps (17 in this example). On HTTP 409, review the replacement plan before making another decision. The CLI requires `approve <session-id> --plan-seq 17`. In Open WebUI use `/tasks` to review and `/approve 17` or `/reject 17` to decide.

```text
GET  /v1/sessions/:id/task-route
POST /v1/sessions/:id/approval                         {"approved":true,"planSeq":17}
POST /v1/sessions/:id/act                              {"profile":"adaptive"} # fast | adaptive | thorough
GET  /v1/sessions/:id/controls                         # Inspect pause/thinking/ultracode/queue state
POST /v1/sessions/:id/pause                            {"reason":"..."} # Cooperative safe-boundary pause
POST /v1/sessions/:id/continue                         {} # Resume paused work & drain queued prompts
POST /v1/sessions/:id/stop                             # Abort in-flight execution cleanly (alias: /cancel)
POST /v1/sessions/:id/retry                            {"bumpThinking":true,"execute":true}
POST /v1/sessions/:id/answer-now                       {"note":"..."} # Interrupt thinking & force final answer
POST /v1/sessions/:id/thinking                         {"level":"high"} # off | low | medium | high | max
POST /v1/sessions/:id/thinking/more                    {"note":"..."} # Step up thinking level & +8k budget
POST /v1/sessions/:id/ultracode                        {"enabled":true} # Thorough + max thinking + Best-of-N
GET  /v1/sessions/:id/queue                            # List non-interrupting follow-up prompt queue
POST /v1/sessions/:id/queue                            {"content":"...","sourceClient":"VSCODE"}
DELETE /v1/sessions/:id/queue                          # Clear queued prompts
POST /v1/sessions/:id/compact                          # Queue agent compaction or set a chat cutoff
GET  /v1/sessions/:id/context                          # Session counts and latest estimated usage
POST /v1/sessions/:id/fork                             {"checkpointSha":"..."} # Atomic state + worktree fork
POST /v1/sessions/:id/steer                            {"content":"..."}
GET  /v1/sessions/:id/goals                            # Inspect living sub-goals
POST /v1/sessions/:id/goals                            {"goals":[{"title":"...","verifierAgent":"test-verifier"}]}
POST /v1/sessions/:id/goals/revise                     {"operations":[...],"reason":"..."}
GET  /v1/sessions/:id/goals/options                    # List structured goal option groups
POST /v1/sessions/:id/goals/options                    {"title":"...","groups":[...],"waitForSelection":false}
POST /v1/sessions/:id/goals/options/:setId/apply       {"selections":{...},"customNotes":{...}} # Batch fine-tune
POST /v1/sessions/:id/goals/verify                     {"goalIds":["..."]} # Parallel specialist verifier dispatch
GET  /v1/sessions/:id/approvals                        # List interactive approvals
POST /v1/sessions/:id/approvals/:approvalId            {"approved":true} # Resume paused agent operation
POST /v1/sessions/:id/node/sync                        # Push verified diff to attached VS Code node
GET  /v1/sessions/:id/nodes                            # Inspect attached VS Code nodes
GET  /v1/sessions/:id/refinement                       # latest bounded Harness² comparison
POST /v1/sessions/:id/git/land                         {"branchName":"feat/..."}
DELETE /v1/sessions/:id/worktree                       # Reclaim completed/failed worktree
POST /v1/sessions/:id/github/approve-push              {"approved":true}
POST /v1/sessions/:id/github/pr                        {"repo":"owner/repo","title":"...","body":"..."}
POST /v1/sessions/:id/checkpoints/restore              {"checkpointSha":"..."}
POST /v1/sessions/:id/resume
POST /v1/sessions/:id/evolution/propose
POST /v1/evolution/proposals/:proposalId/replay
POST /v1/evolution/proposals/:proposalId/apply          {"approved":true}
```

The WebSocket endpoint is `/v1/ws`; the shared `@scrapyard/client` handles
client calls and server-to-client node requests.

## Deterministic guarantees

- `PLAN` cannot call mutating tools; `ACT` requires a persisted, approved Plan.
- Each Coder candidate runs in an independent worktree. Only a Verifier-approved
  candidate's diff is promoted.
- Every successful patch has pre/post Shadow Git checkpoints. Hooks and tests are
  durable evidence in the Event Store.
- Hook failure restores the candidate/session to its pre-tool checkpoint.
- A restart recovers pending `TOOL_PROPOSED` work and expired leased tasks.
- Restores append `CHECKPOINT_RESTORED`; historical events are never rewritten.
- `.env`, credentials, Git metadata, traversal, and >1 MiB patches are blocked.
- MCP tools are configured by name/URL and enforced with an explicit tool
  allowlist.
- VS Code patch and terminal node calls require a modal user decision.

## Docker Compose

Check [the local network requirements](docs/local-inference.md) inside the runtime before using DSH tools. Run `/usr/bin/unshare --user --map-current-user --net -- true` as the service account. Container policies can block unprivileged namespaces. Commands fail closed if isolation is unavailable.

Copy `.env.example`, point `SCRAPYARD_MODEL_FILE` at a local GGUF file, and put
registered repositories under `./repos`:

```sh
cp .env.example .env
docker compose up --build
```

The image runs as the non-root `node` user. `llama-server` is started with
`--no-webui --parallel 4`; `scrapyard-server` owns persistence and scheduling.

## License and public references

Scrapyard is [Apache-2.0 licensed](LICENSE). The [source ledger](references/upstreams.yaml)
records the two authorized UI imports, dependency licenses and workflow references.
Keep [upstream attribution](NOTICE) and the [Orca MIT license](apps/chat-ui/src/lib/orca-mobile/LICENSE)
with redistributed copies.
Product names remain the property of their respective owners.

### Hugging Face Chat UI workspace

Build both clients and the server from the repository root. Set the model
configuration on Harness as described under Local development.

```sh
npm ci
npm run build
mkdir -p repos data
SCRAPYARD_REPOSITORY_ROOT="$PWD/repos" SCRAPYARD_DATA_DIR="$PWD/data" \
  SCRAPYARD_WEB_URL=http://127.0.0.1:3080 npm start
```

In a second terminal run `npm run start:web` and open
[the Web workspace](http://127.0.0.1:3080/). For live development use
`npm run dev:web`. See [Web setup](apps/chat-ui/README.md) for TLS and testing.

Start a conversation, attach a project later or resume a session from VS Code.
The [client MVP review](docs/client-mvp.md) maps monitor controls to both clients.
Each project session UUID is the chat ID. The board uses the same Harness API for
Plan/Act, agent runs, immutable checkpoint diffs and old/new line comments.
**Send to agent** submits one note or a selection of notes across files in
one checkpoint as a single steering message. The sidebar filters conversations
waiting for approval. Text drafts stay in memory when switching conversations.
See [tested client workflows and open gaps](docs/client-ports.md).

Set `SCRAPYARD_URL` in the frontend to the private Harness endpoint
(default `http://127.0.0.1:8080`). Set `SCRAPYARD_WEB_URL`
on the Harness server to redirect its root to the frontend. The original live
monitor remains available at `/monitor`. The frontend reads session data
through the Harness API. The same SQLite event store provides chat history for both Web and VS Code. MongoDB is unnecessary for the workspace build.

The Web workspace subscribes to authenticated server-sent events. The VS Code
extension subscribes to the same committed session events over WebSocket.
Keep both clients open to see chat messages and task progress as they arrive.
On a new browser profile, open the workspace and approve its pairing code
once in VS Code. The Web client enters the requested conversation
automatically. Device authorization survives client and service restarts.
Use **忘記此瀏覽器** to revoke the current device. A year of inactivity or
clearing the browser's site data also requires pairing again. Previous
in-memory browser logins require one new pairing when upgrading.
From a shell on the server, the equivalent approval command is
`node packages/server/dist/cli.js approve-web --database <database-path> <code>`.

With `SCRAPYARD_CONTINUOUS_ENABLED=true`, approving a plan makes its pending
tasks eligible for the server runner, including after both clients disconnect.
Check `continuousRunner` at `/health`. Keep the Harness service, SQLite data
directory and worktrees on persistent storage. Tasks requiring user approval
or a VS Code capability still require that input or device.

The single-host deployment is intended for a trusted team with shared project
visibility. Each session has a Git worktree on the server. Build and test
processes run with the service account's OS permissions. For untrusted projects
or private tenants, provision separate execution environments and enforce
project membership on every API and subscription.
