# Agent Plugin 設計盤點與修補計畫

## v0.19.0 對話工具權限

[Web 工作區設定](workspace-settings.md)沿用外掛檢查結果，提供單一對話的工具與 MCP 開關。主排程與子目標驗證員共用受限的工具介面，在提交模型請求和執行工具時分別確認權限。兩者的在途撤銷案例見 [integrations.plugins 與 integrations.goals](../packages/server/tests/integrations.test.ts)。角色頁顯示一般任務的路由預覽。版本、來源與已知缺口見 [Web 功能盤點](web-feature-inventory.md)。

## v0.17.0 外掛與角色檢查

在 VS Code 0.13.0 執行 **Scrapyard: Inspect Agent Plugins**。輸入「用 MCP 搜尋工具」或直接按 Enter。輸出面板會列出安裝版本、Skills、MCP 宣告數、工具擁有者、可用與選中的工具，以及遭角色或群組擋下的項目。範例文字會傳給目前連線的 Harness，預覽不呼叫模型、不執行工具，也不儲存為對話。伺服器管理員可在受保護的 API 查詢 `GET /v1/plugins/capabilities`，檢查空白任務的預設路由。

| 驗收       | v0.16.0 實測                                                                    | v0.17.0 目標與回歸                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 宣告與註冊 | 35 個宣告、36 個實作，沒有診斷                                                  | 36 對 36。檢查重複、漏登、角色、群組、唯讀性與實作識別碼。見 `plugins.audit`                                                         |
| Explorer   | 21 個名稱，20 個通過權限，MCP 搜尋被擋                                          | 21 個均通過角色篩選。可選到搜尋，`mcp.call` 仍被拒絕。見 `plugins.scope`、`plugins.ide`                                              |
| 安全驗證員 | 宣告 7 個，實際 6 個                                                            | 保留 6 個唯讀工具。移除無效的 `code_hygiene` 宣告，沒有授予 shell。見 `plugins.scope`                                                |
| 驗證員解析 | 不存在的名稱會改用一般驗證員，從 6 個工具變成 19 個。填 Explorer 時也能進入派工 | 在整批開始前核對角色，錯誤回 409，寫入 `GOAL_VERIFICATION_BLOCKED`。不建 checkpoint，不派工，不變更目標完成狀態。見 `plugins.verify` |
| MCP 清單   | 暫存服務列出 8 個工具，只允許 1 個，搜尋可見其餘工具                            | 只索引允許的 1 個。直接呼叫未授權工具仍被拒絕。見 `mcp.filtered`                                                                     |

工具清單是一般任務的確定性預覽。角色可用表示通過名稱、角色與群組檢查。選中表示此工作敘述觸發路由。真正執行時還有專案定義、服務狀態、Plan/Act 與人工核准。子目標直接使用驗證員定義，Harness² 試驗還會縮小清單。`mcp.call` 的內建角色上限為 Coder 與 custom，兩者仍須具備適用的群組與工具權限。檢查不授予新權限。

本版保留外掛 1.0.0 格式。下方歷史盤點中關於工具漏登、MCP 搜尋篩選、安全驗證員與指定角色的問題已由上表覆蓋。接下來優先處理工作區隔離、工具目錄動態刷新、建置重現與跨庫復原。

## v0.16.0 實測與判斷

2026-12-18 在 `6eceea1` 重做下方盤點，限內建套件、合成專案及暫存 MCP 伺服器。外部模型成本引用有版本的歷史證據。同一個伺服器上，VSIX 0.9.4 拒絕帶有核准數的清單，0.12.1 正常讀取。主線直接更新擴充套件。

**定位為可供同一信任範圍內日常使用的工程預覽版。** 已能從瀏覽器與 IDE 接手同一任務，將核准、工作樹、checkpoint 和回歸證據串接。新舊版用戶端混用曾讓已有六筆資料的視窗整份清單打不開。驗收產品時要從既有安裝升級，不能只測一組同步編譯的前後端。

- **工作區邊界**　[裝置授權](../packages/server/src/http/web-access.ts)依有效裝置、HTTP 方法與路徑判斷。[任務中心](../packages/server/src/http/task-center.ts)查詢共用資料庫的開發工作階段。兩者未提供各帳號對每個 repo 的隔離。工作樹能分離 Git 變更，[終端機](../packages/server/src/terminal/exec-runner.ts)仍會用主機程序跑命令。讓互不信任的團隊共用之前，先實測跨使用者讀取、核准、工具執行、網路和資源限制。
- **重啟恢復**　任務中心持久化收件紀錄，同一識別碼重送可避免重複受理。進行中的規劃靠記憶體追蹤，中斷後顯示狀態，尚無跨庫批次續跑。驗收時在受理後、模型回覆前及第二庫失敗時中止服務。重啟後應能看到每庫結果，只有人確認的未完成項目可重試。
- **模型品質**　[改名實測](failure-evidence.md)修補後兩組都正確完成 12/12，LSP 組總 tokens 少 7.5%，仍有 17 則含未知工具的回覆。[Harness²](harness2.md)的七筆紀錄重跑同一題，未證明可泛化。下一輪以跨檔重構、診斷修補、MCP 查證、拒絕越權、失敗恢復及跨庫相依各五題做起，凍結基準和種子。只將未重試前的獨立首次成功算入首次成功率，另外列出重試成功、錯改檔案、拒絕、耗時、tokens 與每題退步。涉及越權或遺失資料的退步單獨阻擋採用。

### 先讓權限和實際工具一致

12 個套件、17 個 Skills、6 個 agent、14 份提示檔、1 個 MCP 宣告。35 個工具有 22 個標記唯讀。兩個套件沒有模型工具，分別提供結構審查及 TOON 編碼。相同名稱的 35 組角色欄位一致，沒有重複名稱。執行期有 36 個工具，診斷清單卻是空的。

| 優先序與證據                                                                                       | 目前觀察                                                                                                                      | 建議的完成條件                                                                                                   |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| P0　[子目標驗證](../packages/server/src/goals/service.ts)                                          | 隔離專案用模擬模型確認，找不到指定驗證員會改用一般驗證員，選到 Explorer 也能進入驗證。實驗只觀察工具描述，沒有實際執行工具    | 缺少、拼錯或角色不符時留下明確阻擋事件，不能自動擴大權限。一般排程及子目標各測允許和拒絕                         |
| P1　[宣告核對](../packages/server/src/services.ts)與 [PluginBus](../packages/plugins/src/index.ts) | 執行期多出 `mcp.search_tools`。Explorer 明列 21 個工具，通過群組與角色篩選剩 20 個。輸入「用 MCP 搜尋工具」路由選中後仍不可用 | 啟動與 precommit 雙向比對擁有者、名稱、角色、群組、實作與唯讀性。Explorer 能查目錄，直接要求 `mcp.call` 仍被拒絕 |
| P1　[安全驗證員](../plugins/scrapyard-goal-mode/io.scrapyard.harness/agents/security-verifier.md)  | 宣告 7 個工具，有效 6 個。缺少的 `code_hygiene` 同時有檢查與修復能力                                                          | 讓安全驗證員讀取既有檢查結果，移除不合適的工具宣告，保持無 shell、無修復權限                                     |
| P1　[MCP 搜尋](../packages/server/src/mcp/hub.ts)                                                  | 暫存服務提供 8 個工具，只允許 1 個。搜尋仍找到未允許的 `scrapyard_list_skills`，實際呼叫已正確拒絕                            | 先按權限篩選再建立供模型搜尋的索引，驗證無權工具的名稱、描述和 schema 不出現在搜尋結果，呼叫時再次驗證           |
| P2　[Skills 載入器](../packages/plugins/src/agent-plugin.ts)                                       | 目錄向模型提供摘要，但探索階段已從磁碟讀完整個檔案                                                                            | 限制前言讀取量，啟用時再檢查路徑與讀取正文，測試大檔與載入後更換檔案                                             |

額外把 [ToolRouter](../packages/server/src/agents/tool-router.ts) 的八組內建工具全部選上，以角色上限跟可路由結果比較。Coder 仍未取得 `code_search.repo_map`、`lsp_check`、`code_hygiene`，一般 Verifier 未取得 `filesystem.list_dir`、`code_search.symbol_nav`。這只描述該路由，部分檢查會在補丁流程自動執行，子目標驗證也有另一條路徑。應逐項標示為系統自動執行、模型可選或刻意保留，避免為了縮小差額一次開放所有工具。

### 外掛翻新與候選專案

保留 Agent Plugins 1.0.0、固定工具清單與現有套件名稱。先在 `io.scrapyard.harness/` 和伺服器整合執行期資訊。核心持有授權、Plan/Act、事件、工作樹與 checkpoint。外掛提出能力或證據，不能核准自己的動作。

| 建議順序      | 可以聚合的現有零件                                         | 第一次驗收                                                                                                                                                                                                       |
| ------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1　外掛診斷   | Registry、PluginBus、AgentDefinition、ToolRouter、MCP 搜尋 | 從角色與任務重建工具清單，逐項解釋排除原因。加一項漏登、角色矛盾或重複註冊就會被本機選測攔下。以 [MCP Inspector](https://modelcontextprotocol.io/docs/tools/inspector) 另驗傳輸與工具清單                        |
| 2　建置與驗證 | 專案範本、Smart Terminal、hygiene、LSP、結構差異           | 以 [Dev Container CLI](https://containers.dev/supporting#devcontainer-cli) 作可選供應者，兩個乾淨工作區用同一基準、鎖檔和工具版本各自通過建置。先預覽掛載及網路權限，未核准不得執行                              |
| 3　任務證據   | Goal Mode、Harness²、TOON、失敗重播、事件摘要              | 用 [Harbor](https://docs.harborframework.com/) 做外部對照，讓本機與外部評分器獨立評分同一補丁。用 [OpenTelemetry JS](https://opentelemetry.io/docs/languages/js/) 匯出耗時、重試和成本，預設排除原文、權杖及路徑 |
| 4　跨庫交付   | 任務中心、Git Workflow、GitHub、結構審查                   | API 成功而 Web 失敗時保留兩份收件紀錄與依賴順序，能單獨重試。推送及 PR 仍需明確核准                                                                                                                              |

候選專案目前只列為評估對象。導入時逐一補來源、契約、能力、缺口、測試並檢查授權。建議先證明第一批修正能減少無效工具呼叫，再增加供應者。下一節保留早期盤點，以便比對。

## 歷史基準

基準為 [Harness v0.12.0](https://github.com/u9401066/scrapyard-harness/tree/v0.12.0)，盤點日期為 2026-12-17。這份表分開記錄套件宣告、伺服器實際註冊、角色可以使用的能力，以及還要驗證的行為。下方排程為建議順序，未標示完成的項目都還待實作。

**先修正能力對照，再擴充外掛。** 12 個內建套件都通過本機驗證。實際載入後，外掛目錄能列出 35 個工具，DSH 註冊了 36 個。還有兩個角色在定義裡列了工具，套用群組限制後卻看不到。現有診斷沒有報告這三項差異。

## v0.12.2 後續驗證

下方保留 v0.12.0 的原始觀察。本次處理兩個已能重現的問題。

- [繁中改名路由](../packages/server/tests/rename-routing.test.ts) 現在會選用已授權的 `lsp_refactor`。否定、解說、程式識別字和後續指示有獨立案例。[實測紀錄](failure-evidence.md)分開比較工具選擇、最終完成和成本。
- [一般任務與子目標測試](../packages/server/tests/failure-evidence.test.ts) 驗證傳入空名稱清單時，沒有工具可列舉及呼叫。自訂 agent 若省略 `toolNames`，規格解析後會得到空清單，需要明列所需工具。直接使用 PluginBus 且未提供名稱限制時，仍依群組和角色篩選。

## 盤點範圍

以測試工作區啟動 Harness，載入 [plugins/](../plugins)，關閉使用者外掛目錄與 GitHub 操作。合計 17 個 Skills、14 份提示檔宣告、6 份 agent 定義、1 個 MCP 伺服器宣告。35 個工具宣告中有 22 個標為唯讀。這是整個服務的清單，每次模型請求只會取得經過篩選的子集。

[NSForge 與 Asset-Aware 範例](../examples/user-plugins/README.md) 另行通過包裝驗證，未計入內建數量。未連接個人安裝的服務，也未測試這兩個外部程式的實際回覆。

| 內建套件                                                    | Skills／工具宣告 | 用途及現有測例                                                                                                            | 下一次修改要驗收的行為                                               |
| ----------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| [core](../plugins/scrapyard-core)                           | 6／10            | [檔案與搜尋隔離](../packages/server/tests/dsh-tools.test.ts)、[MCP 傳輸](../packages/server/tests/mcp-hub.test.ts)        | 工具目錄與執行期雙向一致。Explorer 能查目錄，仍不能代為呼叫 MCP      |
| [code-search](../plugins/scrapyard-code-search)             | 1／4             | [程式碼地圖、搜尋、符號導覽與讀取](../packages/server/tests/code-search.test.ts)                                          | 搜尋索引更新後，新舊符號與檔案路徑都正確，輸出維持預算               |
| [code-mutate](../plugins/scrapyard-code-mutate)             | 1／2             | [結構化補丁與 AST 改寫](../packages/server/tests/code-mutate.test.ts)                                                     | 中英文同義任務得到相同重構工具，跨檔失敗不留半套變更                 |
| [smart-terminal](../plugins/scrapyard-smart-terminal)       | 1／2             | [有限指令與持續 PTY](../packages/server/tests/smart-terminal.test.ts)                                                     | 中斷後能查明工作狀態，取消只影響原工作階段                           |
| [code-hygiene](../plugins/scrapyard-code-hygiene)           | 1／1             | [修正、殘餘問題與失敗還原](../packages/server/tests/code-hygiene.test.ts)                                                 | 分別驗證只檢查與可寫入的權限，保留禁止新增抑制註解的檢查             |
| [lsp-verify](../plugins/scrapyard-lsp-verify)               | 1／2             | [診斷差異與重構](../packages/server/tests/code-mutate.test.ts)、[LSP 路由](../packages/server/tests/lsp-provider.test.ts) | 核心的 `lsp.call` 依語言、操作及優先序挑選供應者。無供應者時明確報錯 |
| [structural-review](../plugins/scrapyard-structural-review) | 1／0             | [符號差異](../packages/server/tests/structural-diff.test.ts)與[實體合併](../packages/server/tests/entity-merge.test.ts)   | 供應者停用或缺席的結果可預測，同一實體有衝突時不自動合併             |
| [git-workflow](../plugins/scrapyard-git-workflow)           | 1／5             | [歷史、提交、整合與清理](../packages/server/tests/v04-plugins-and-loop.test.ts)                                           | 多工作樹同時執行時，候選變更及清理範圍限於原任務                     |
| [github](../plugins/scrapyard-github)                       | 1／3             | [啟用開關與 PR 推送核准](../packages/server/tests/v04-plugins-and-loop.test.ts)                                           | 關閉、未核准或核准已失效時均不推送。查詢權與發布權分開測             |
| [goal-mode](../plugins/scrapyard-goal-mode)                 | 1／4             | [子目標、修訂與平行驗證](../packages/server/tests/v07-living-goals-and-acp.test.ts)                                       | 指定驗證員的工具清單與實際權限相符，改用其他驗證員時有明確記錄       |
| [reasoning-assist](../plugins/scrapyard-reasoning-assist)   | 1／2             | [推理檢查點與外部評估](../packages/server/tests/v08-streaming-reasoning-mcp.test.ts)                                      | 評估端逾時或未設定時，能辨別哪些結論有外部證據                       |
| [toon](../plugins/scrapyard-toon)                           | 1／0             | [內部交接、截斷、解碼與快取](../packages/server/tests/agent-messages.test.ts)                                             | 用相同資料核對解碼結果、token 用量與任務成功率，分開看表格與巢狀資料 |

最後一欄是維護時的驗收方向，部分已有測試。零工具有兩種合理用途。結構審查提供演算法，TOON 提供內部訊息編碼，兩者都無須增加模型命令。

## 設計原理與落實程度

| 原理                                                                      | 已落實的部分                                                                                                                                                                                                  | 邊界與缺口                                                                                                                                                                                                       |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 可攜性與關注點分離                                                        | [載入器](../packages/plugins/src/agent-plugin.ts) 在本機驗證 [Agent Plugins 1.0.0](https://github.com/agentplugins/agent-plugins-spec/blob/main/spec/1.0.0.md)。通用套件、Skills、MCP 與 Harness 專屬擴充分開 | [上游 1.1.0](https://github.com/agentplugins/agent-plugins-spec/blob/main/spec/1.1.0.md) 已發布。專案維持 1.0.0，尚未驗證 1.1.0。工作樹 hooks 與可攜式 `hooks.json` 有不同的生命週期                             |
| [漸進式揭露](https://agentskills.io/specification#progressive-disclosure) | [SkillRuntime](../packages/server/src/skills/runtime.ts) 只把摘要和來源放進目錄，啟用後才交給模型正文。[ToolRouter](../packages/server/src/agents/tool-router.ts) 先選取任務需要的工具                        | 載入器建目錄時仍整檔讀取 `SKILL.md` 以解析前言。模型已省下正文，磁碟讀取尚未延遲                                                                                                                                 |
| 最小權限與多層檢查                                                        | [PluginBus](../packages/plugins/src/index.ts) 同時依工具群組、名稱與角色限制列舉和執行。[ToolPolicy](../packages/server/src/policy.ts) 及 Plan／Act 控制寫入                                                  | 角色定義可能列出不可用工具。名稱清單為空與未指定的語意也要跨呼叫端核對                                                                                                                                           |
| 開放封閉原則與依賴反轉                                                    | 安裝 Skills、MCP 或 stdio LSP 供應者可沿用既有介面。[LSP 登錄表](../packages/server/src/lsp/registry.ts) 負責選擇供應者                                                                                       | 多數 DSH 工具仍由 [services.ts](../packages/server/src/services.ts) 依名稱綁定內建實作。結構合併由[排程器](../packages/server/src/agents/multi-agent.ts)直接呼叫 TypeScript 函式。安裝宣告本身不會載入任意程式碼 |
| 失敗隔離與可復原性                                                        | [套件測試](../packages/plugins/tests/agent-plugin.test.ts) 覆蓋無效組件及路徑限制。[工作流程](../packages/server/src/workflow/engine.ts) 將補丁與 checkpoint、hooks、事件串接                                 | 診斷清單只反映有檢查的條件。工具註冊比對仍是單向，應區分「已發現」「已註冊」「本角色可用」                                                                                                                       |
| 在模型邊界節省上下文                                                      | [TOON 編碼器](../packages/server/src/plugins/agent-messages.ts) 共用交接格式，保留原生工具參數、核准與事件資料。[MCP 搜尋](../packages/server/src/mcp/hub.ts) 按需回傳相關工具                                | 編碼的節省幅度與資料形狀有關。可搜尋工具也仍須通過呼叫權限檢查                                                                                                                                                   |

## 優先修補順序

### 第一批，讓宣告和行為一致

1. **雙向核對工具契約**。本次從 `GET /v1/plugins` 取得 35 個宣告，全部都有對應的 DSH 實作。但 [core](../plugins/scrapyard-core/io.scrapyard.harness/extension.json) 未列出已註冊的 [`mcp.search_tools`](../packages/server/src/plugins/core-plugins.ts)。現有 `validateClientExtensions` 校驗群組、唯讀性與實作識別碼，未比對角色或反向檢查。建議補上既有搜尋工具的宣告。測試要能指出漏列、多列、重複與角色不一致，區分刻意保留的內部工具。
2. **修正角色可見性**。[Explorer](../plugins/scrapyard-core/io.scrapyard.harness/agents/explorer.md) 的名稱清單含 `mcp.search_tools`，群組卻缺 `mcp`。路由有選到工具，套用權限後消失。[security-verifier](../plugins/scrapyard-goal-mode/io.scrapyard.harness/agents/security-verifier.md) 列出 `code_hygiene`，卻未獲得 `shell` 群組。建議讓 Explorer 僅能搜尋 MCP。安全驗證員優先使用已有的檢查證據，移除不適用的宣告或限制為唯讀檢查。兩者都要測試拒絕越權呼叫，避免為了消除差異而整組放行。
3. **釐清空清單**。[一般排程](../packages/server/src/agents/multi-agent.ts) 與[子目標驗證](../packages/server/src/goals/service.ts) 在工具名稱清單為空時會省略名稱篩選。PluginBus 對「空陣列」和「未指定」有不同語意。先定義兩者預期結果，再用無工具、明確限名與僅限群組的測例驗證列舉和執行一致。此項為程式碼觀察，未判定已發生越權。

### 第二批，避免移植後功能消失

- **中文路由**。相同的 Coder 設定下，`rename function and update call sites` 會選到 `ast_rewrite` 與 `lsp_refactor`，`重新命名函式並更新所有呼叫端` 沒有選到。加入繁中、英文、混合語句與否定句測例。沿用固定工具清單，不增加模型命令。
- **區分設定與實際生效值**。[工作樹 manifest](../scrapyard.manifest.yaml) 列了插件路徑與 Skills 目錄。實際安裝來源由[伺服器設定](../packages/server/src/config.ts)和服務初始化決定，專案 Skills 目錄由 SkillRuntime 選定。[執行參數覆寫](../packages/server/src/manifest-runtime.ts) 只讀取部分路由及快取設定。建議列出設定來源、有效值和未採用欄位，避免讓工作樹自行授權載入外掛。
- **補上自動回歸**。[暫存檔選測](../scripts/staged.mts) 已驗證套件與基本載入。規劃讓工具或角色宣告變更同時跑雙向對照及角色測例，TOON、MCP、LSP 再各自選測。發版時核對所有內建外掛及兩個範例。下方盤點目前需手動執行。

### 第三批，按需求擴充

- 將 Skills 的前言讀取與正文讀取分開，驗收時記錄實際讀取範圍。啟用時重新確認路徑仍在允許範圍內。
- 讓結構審查及合併供應者的選擇、優先序、故障處理可以測試。保留受信任的實作清單。
- 另建 1.1.0 相容性測例，先確認版本選擇、未知欄位、路徑和 hooks 信任政策。保留 1.0.0 既有套件測試。[MCP 的 stdio 與 Streamable HTTP](https://modelcontextprotocol.io/specification/latest/basic/transports) 已有整合測試，舊式 SSE 只提供診斷。1.0.0 將舊式 SSE 列為選用，依實際需求排程。

## 如何重做盤點

從專案根目錄執行。首次安裝先跑 `npm ci` 和 `npm run build:core`。前兩行驗證套件格式，後段在暫存工作區比較實際註冊、角色篩選和指定情境的路由。不連線到外部模型或啟動範例 MCP 服務。

```sh
npm run plugins:validate
node_modules/.bin/tsx packages/plugins/src/validate-cli.ts examples/user-plugins
node --import tsx --input-type=module <<'NODE'
import { fixtureWorkspace, FakePlanningModel } from "./packages/server/tests/helpers.ts"
import { createApp } from "./packages/server/src/http/app.ts"
import { ToolRouter } from "./packages/server/src/agents/tool-router.ts"

const fixture = await fixtureWorkspace()
try {
  const app = createApp(fixture.settings, new FakePlanningModel())
  try {
    const { agentPlugins, agentDefinitions, pluginBus } = app.services
    const plugins = agentPlugins.list()
    const listed = plugins.flatMap(p => p.harnessExtension?.tools ?? [])
    const registered = pluginBus.list()
    const missing = (a, b) => a.filter(t => !b.some(u => t.name === u.name)).map(t => t.name)
    console.table(plugins.map(p => ({
      name: p.manifest.name, skills: p.skills.length, mcp: p.mcpServers.length,
      tools: p.harnessExtension?.tools.length ?? 0
    })))
    console.log({ declared: listed.length, registered: registered.length,
      onlyDeclared: missing(listed, registered), onlyRegistered: missing(registered, listed),
      diagnostics: agentPlugins.diagnostics().map(d => d.code) })
    const all = ["rename", "refactor", "git-forensics", "github", "goals", "reasoning", "interactive-shell", "mcp"]
    const maximum = new ToolRouter({classify: async () => ({activatedBundles: all})})
    for (const d of agentDefinitions.list()) {
      const scope = toolNames => pluginBus.scoped({ sessionId: "audit", agentRunId: "audit",
        role: d.role, groups: d.toolGroups, toolNames })
      const allowed = scope(d.toolNames)
      console.log(d.name, "excluded", d.toolNames.filter(name => !allowed.has(name)))
      if (!["coder", "explorer", "verifier"].includes(d.name)) continue
      const possible = await maximum.route({definition: d, objective: "audit", taskTitle: "audit",
        githubEnabled: true, hasMcpServers: true})
      console.log(d.name, "outside router", d.toolNames.filter(n => !possible.toolNames.includes(n)))
      for (const taskTitle of ["用 MCP 搜尋工具", "重新命名函式並更新所有呼叫端",
        "rename function and update call sites"]) {
        const route = await new ToolRouter().route({ definition: d, objective: taskTitle,
          taskTitle, githubEnabled: false, hasMcpServers: true })
        const names = scope(route.toolNames).list().map(t => t.name)
        console.log(taskTitle, route.activatedBundles, names.filter(n => /mcp\.|rewrite|refactor/.test(n)))
      }
    }
  } finally { await app.close() }
} finally { await fixture.cleanup() }
NODE
```

這段檢查只列出差異，沒有改動權限。角色清單檢查使用明確指定的名稱，未模擬空清單在排程器裡的轉換。路由示例列出篩選後與 MCP 和重構有關的工具，未呼叫這些工具。

每次增刪外掛、替換上游版本或調整角色時，更新對應列，附上可重現案例、預期允許和拒絕的操作，以及通過測試的版本。保留舊版盤點作為比較基準。

### 重現 MCP 搜尋與呼叫的差異

沿用上方前置條件。暫存服務只允許列出外掛。預期搜尋不會揭露其他工具，直接要求列出 Skills 也會被拒絕。在 v0.16.0，搜尋仍找到該工具，呼叫正確拒絕。

```sh
node --import tsx --input-type=module <<'NODE'
import {fixtureWorkspace,FakePlanningModel} from "./packages/server/tests/helpers.ts"
import {createApp} from "./packages/server/src/http/app.ts"
import {McpHub} from "./packages/server/src/mcp/hub.ts"
const f=await fixtureWorkspace()
try {
 const app=createApp(f.settings,new FakePlanningModel())
 const url=await app.listen({host:'127.0.0.1',port:0})
 const hub=new McpHub(JSON.stringify([{name:"self",url:url+"/mcp",tools:["scrapyard_list_plugins"]}]))
 try{
 const cat=await hub.catalog();
 const search=await hub.searchTools({query:"scrapyard_list_skills"})
 console.log({advertised:cat[0]?.tools.length,allowed:1,searchShowsDenied:search.matches.some(r=>r.name==="scrapyard_list_skills")})
 try{await hub.call("mcp","scrapyard_list_skills",{server:"self"},{sessionId:"test",agentRunId:"test",role:"coder",groups:["mcp"]});throw new Error("unexpected success")}catch(e){if(!/not allowlisted/.test(e.message))throw e;console.log("call denied")}
 }finally{await hub.close();await app.close()}
}finally{await f.cleanup()}
NODE
```
