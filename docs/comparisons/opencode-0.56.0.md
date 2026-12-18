# Scrapyard 與 OpenCode 的 Agent 組裝審查

2026-12-18　·　[Scrapyard v0.56.0][sy]（61f08d4）　·　[OpenCode v2.6.3][release]（[af61279][oc]）

**優先改善「為什麼這個角色此刻需要這個工具」。** 現有組裝畫面已能呈現能力與使用紀錄，下一步應讓一個決策同時驅動預覽、模型請求和可回查的理由。使用者應能在核准工作前，知道加上一條限制、停用一個外掛，或換一個模型會改變哪些工具。單看安裝數或工具呼叫次數無法回答這些問題。

## 核對範圍

- OpenCode 採 [2026-12-17 正式版][release]和同版原始碼，依 [MIT 授權][license]核對。官方網站為持續更新的 V2 文件，本文同時附上固定版程式位置。既有 [Scrapyard 參考清單][ledger] 中的 OpenCode 命令搜尋及上下文紀錄沿用原版本，本次調查沒有變更這些歷史紀錄。
- 比對可觀察行為與契約，未移植程式、提示或產物。沒有執行 OpenCode 二進位、外部 MCP、真實模型或外部寫入。下方實測只執行 Scrapyard v0.56.0 已建置的純路由函式。引用的本地測例代表已存在的驗收範圍，本次未重跑全套測試。
- 此處「載入」指主機發現、驗證、登錄外掛，「選用」指本輪向模型提供的能力，「授權」指特定動作和目標能否執行。應將三者分開記錄。即使工具列為候選，會話仍可停用它，執行仍須遵守 Plan/Act、角色、工作樹和核准條件。

## 18 組離線路由探測

從 v0.56.0 發行成品以 [AgentDefinitionRegistry][definition] 載入內建 [Coder][coder]、Explorer、Verifier 定義。對 [ToolRouter.routeDeterministic][router] 分別提供合成的工作目標、任務標題與選配驗收條件。預設角色為 Coder，將兩個服務可用旗標設成真，沒有建立連線。計數停在路由器傳回的工具名稱集合，尚未經 PluginBus、對話停用、模型上限或工具實作。下表把測試意圖抽象化，不含私人工作內容。

| 條件                                                            | 組數 | v0.56.0 觀察                               | 建議驗收                                       |
| --------------------------------------------------------------- | ---: | ------------------------------------------ | ---------------------------------------------- |
| 中性中文功能開發                                                |    1 | 7 個基本候選，adaptive                     | 核心列表穩定，無額外連線                       |
| 要求檢視 GitHub issue、明確禁用 GitHub、只在驗收條件禁止建立 PR |    3 | 三組皆 10 個，都加上讀 issue、查 PR、建 PR | 查詢只加入相關唯讀工具，其餘兩組不加 GitHub    |
| GitHub 關閉或 MCP 無來源                                        |    2 | 都回到 7 個                                | 保留，顯示服務不可用或未設定                   |
| Explorer 檢視 GitHub issue                                      |    1 | 10 個，只多兩個 GitHub 唯讀候選            | 保留角色差異。變更任務敘述不得取得寫入權       |
| 明確禁用 MCP                                                    |    1 | 9 個，搜尋與呼叫都被選中                   | 不加 MCP，伺服器連線數為零                     |
| 程式碼引文提到 move、英文禁止重構                               |    2 | 都有 10 個，加入 AST、符號重構和移檔       | 這兩個負例都不增加重構工具                     |
| 只解釋 Git 差異並禁止修改                                       |    1 | 11 個，其中包含 commit                     | 不提供提交能力。必要查詢與寫入分開             |
| 中文重構、架構競態、查看版本紀錄                                |    3 | 都維持 7 個且無額外工具組                  | 使用可重現的正例，分別命中重構、推理、唯讀歷史 |
| 中文要求重新命名                                                |    1 | 8 個，只增符號重構                         | 保留窄範圍正例                                 |
| 中文禁止更名、只解釋更名                                        |    2 | 都維持 7 個                                | 將現有否定與引文處理擴充到其他工具組           |
| 英文除錯及競態                                                  |    1 | 9 個，加入兩個推理候選並建議 thorough      | 同類中文意圖應選出一致的候選與建議             |

**這是選用精準度問題。** 這些數字沒有證明任何越權執行。[GitHub 實作][push]仍要求明確的推送核准。[PluginBus][bus] 還會檢查群組、名稱與角色，[IntegrationAccess][access] 在真正呼叫前會再查一次對話中的撤權狀態。文字規則可減少模型分心，無法代替這些授權檢查。

## 逐項比對

| 面向               | OpenCode v2.6.3                                                                                                                                      | Scrapyard v0.56.0 與具體改善                                                                                                                                                                                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 外掛來源及啟停     | [設定][plugins]可包含套件、固定版本、路徑和有順序的 ID 選擇。[Supervisor][supervisor] 保護核心政策、保留載入失敗前的執行版本並隔離重複 ID            | [服務初始化][services]載入安裝來源，將能力對應到已知實作。[註冊表][registry]能診斷重複名稱和損壞元件。建議增加來源與版本鎖、試載、權限差異和回復。保留禁止工作樹自行啟動任意主機程式的界線                                                                                    |
| Agent 組裝及子代理 | [官方 Agent 文件][agents]及[子代理實作][child]區分主代理與子代理，檢查委派資格、深度、親子歸屬及模型選擇。[回報流程][outbox]處理完成、取消與延後送達 | [角色登錄][definition]與[排程器][scheduler]支援定義覆寫、探索、平行實作、驗證及回報。先建立可預覽的「哪個角色可委派給誰、讀哪些資料、最多幾層、花多少預算」。獨立子工作須有收據、取消與重啟去重，保留 TOON 及隔離工作樹                                                       |
| 啟動條件與 Hook    | [事件註冊][hooks]依領域與事件分發，部分模型回呼可依供應者篩選，註冊可隨作用域解除。上游沒有因此保證能理解自然語言的否定條件                          | Scrapyard 的[工作樹 Hook][syhooks]有工具前、工具後及停止三階段，與[任務工具組路由][router]各有不同職責。建議新增純資料的觸發規則，先支援角色、工作階段、已登記來源、語言及模型能力。實作仍由主機提供，無權額外啟動 shell                                                      |
| 工具與資源權限     | [官方權限說明][perms]與[固定版判定器][policy]以動作和資源比對有序規則，可要求核准。需多項資源時先處理拒絕，再處理需詢問項                            | 目前有角色、群組、名稱及對話停用，部分高風險服務另有專屬核准。可在既有固定工具集合內增加受控資源篩選，例如 MCP 服務與方法、技能來源及委派角色。專案規則只能縮小上層允許的集合，禁止以覆寫順序取消保護                                                                         |
| 技能               | [技能來源][skills]支援本地及網路目錄，[技能工具][skilltool]在使用前核對技能權限，交付選中的指示與資源                                                | [SkillRuntime][skillsy]能處理專案優先、路徑及來源核對。[目錄讀取][skillread]仍會讀完整檔案後解析前言。先限制前言讀取長度，再於啟用時核對來源與版本，並分開處理可見、可建議、可啟用。避免自動下載與執行任意外部技能                                                            |
| MCP                | [官方 MCP 文件][mcpdocs]說明預設自動連線與驗證。[生命週期][mcplife]區分未啟用、連線中、需登入和可退避的失敗等狀態                                    | [McpHub][hub]有免連線總覽、依需連線、單一連線共用、工具白名單和關閉處理。保留免連線預覽，另補失敗分類、下次可重試時間、同目標併發去重以及撤權後的失效測試                                                                                                                     |
| 模型和工具上限     | [模型目錄][models]提供模型及其可用變體，[模型解析][resolve]核對選擇。[工具政策][modeltools]依選用模型過濾編輯工具                                    | [模型路由][routes]已有依角色選擇模型、後備、視窗、工具上限及修補方式。現在[工具預覽][preview]採任務概述，而[執行路徑][actual]還會套用步驟、動態策略及上限。兩邊應共用同一份候選篩選與排序，回報預算捨棄原因。保留必要的讀取與修補工具，對使用者明選但不可用的模型顯示清楚結果 |
| 執行證據           | [外掛狀態與回收][activation]處理載入失敗及註冊範圍，不能據此推論能自動評估每個外掛的任務成效                                                         | [組裝投影][assembly]已統計工具返回、失敗、重複阻擋、模型上下文與快取。擴充為每一輪「候選、實際提供、呼叫、拒絕、驗證成功」的分層證據。工具成功返回只能代表工具完成，任務結果還要看測試及驗收                                                                                  |
| 錯誤重試           | [模型重試政策][retry]使用有上限的供應者等待時間，另為可能重複計費的一次性請求限制重試條件                                                            | [ACT][act]對部分 HTTP 錯誤採固定退避，[PLAN][plan]有結構修補但 HTTP 錯誤直接失敗。先統一錯誤分類、重試時間上限、取消與證據，再逐路由套用，避免重送已成功工具                                                                                                                  |

## 建議的產品契約

以「修正一段程式碼」為例，選中 Coder 後使用者應能看到基本工具、任務額外要求的工具，以及被排除項目及理由。改成 Explorer 時立即顯示差異。從「只查詢 issue」切換到「建立 PR」後，後者要標記待核准，不能把開啟外掛當成推送許可。可用相同的工作目標和基準版本重播，定位差異出在規則、角色、模型還是外掛版本。

| 順序       | 輸入                                           | 可做的事                                          | 不允許的副作用                                   |
| ---------- | ---------------------------------------------- | ------------------------------------------------- | ------------------------------------------------ |
| 主機載入   | 已驗證的套件、來源、版本、實作 ID              | 建立能力目錄，保留錯誤元件診斷                    | 任意執行專案內程式、隱藏重名衝突                 |
| 任務建議   | 明確指定、任務描述、角色、專案類型、模型能力   | 給出可選的工具、技能或 MCP 來源，記錄命中來源類別 | 以對話或引文新增權限、送出網路請求               |
| 有效工具   | 主機白名單、角色、會話停用、最小模式、工具上限 | 穩定排序，列出排除原因和必要條件                  | 關閉衛生檢查、繞過核准、任意加入模型工具         |
| 執行前     | 最新撤權狀態、目標資源、工作樹、Plan/Act、核准 | 再次核對與派送，拒絕時記錄安全分類                | 沿用過期授權、把工具曝光視為操作許可             |
| 完成及比較 | 工作 ID、規則版本、角色、工具狀態、測試與成本  | 對照同一任務有無某元件的成效                      | 匯出原始提示、工具參數、內部端點、憑證或例外全文 |

啟動規則可在專用的 `io.scrapyard.harness/` 擴充層逐步宣告，維持 Agent Plugins 1.0.0 的通用 manifest。先用經過驗證的有限列舉與資料欄位，禁止任意運算式、外部腳本及未核准網路動作。模型前綴以同一輪確定的工具集為準，執行期間撤權立即生效，新增能力等到下一個安全邊界再評估。

## 與先前 Pi 審查的交集

v0.43.0 的問題須按 v0.56.0 重新判讀。[取消測例][cancel]現在要求第一筆寫入的收據保留並阻斷後續寫入。[工作領取][queue]要求 ACT、RUNNING、有計畫且既有工作均完成，才會將後續訊息出列、建立步驟並取得租約。[分支及回滾測例][queuedtests]涵蓋閘門、重啟與失敗後保留訊息。仍應區分「出列時機」與「新增工作有無獨立的人類授權」，前者無法自動證明後者。模型限流、版本回復和條件預覽仍值得優先投資。

## 驗收順序

1. **P0　避免誤選與錯誤承諾。** 固定前述 18 組，補上技能同名、會話撤權、最小模式、未知路由和工具上限 4 的案例。比較完整預覽與送到替身模型的實際工具名及順序。若預覽只有目標，應明示缺少哪些條件。預覽啟動的外部程序數和模型呼叫數均須為零。
2. **P0　保護政策。** 模型已取得工具列表後撤權，工具實作呼叫數應為零。禁止工具的專案規則不可被使用者任務文字或其他配方重新打開。既有測例可從 [integrations.plugins、integrations.goals、integrations.models][integrationtests] 及 [plugins.scope、mcp.filtered][plugintests] 延伸。
3. **P1　外掛生命週期。** 利用[既有配方版本核對][recipes]做更新前差異、試載及回復。用損壞的新版本、重名工具與舊目錄版本重播，既有工作持續使用原版本，新工作只能選取通過驗證的版本，失敗保留可追溯紀錄。不要把外掛管理變成自動安裝遠端任意程式的入口。
4. **P1　模型與重試。** 以合成 HTTP 429 和七秒等待指示，驗證等待可取消且未提早重送。401 不重試，重試總成本有上限，已成功的工具零重播。另測更換模型後的工具上限、可用編輯格式、上下文預算與資料傳送範圍。
5. **P2　委派與能力試驗。** 在同一模型、固定任務、相同工作樹基準與預算下，只變動一個元件或規則。分開記錄精確修改、完整通過、拒絕越權、誤選與漏選、工具上限截斷、延遲、輸入和輸出 token、快取命中及費用。以逐題退步清單判斷是否保留變更。離線測選用正確性，真實模型以另外核准的端點執行，避免將本次路由探測推論為模型品質提升。

### 本地既有回歸入口

- [Agent Plugin 探索、越界阻擋與技能隔離][loadertests]及[整合設定測例][integrationtests]。
- [組裝與配方證據][recipetests]涵蓋 `assembly.trace`、`assembly.probe`、`recipes.atomic`、`recipes.scope`、`recipes.catalog`。
- [角色與 MCP 權限測例][plugintests]、[取消與收據][cancel]、[工作派送交易][queuedtests]。本報告列出的新增驗收屬建議項，未登記成已完成的回歸 ID。

[sy]: https://github.com/u9401066/scrapyard-harness/tree/v0.56.0
[release]: https://github.com/anomalyco/opencode/releases/tag/v2.6.3
[oc]: https://github.com/anomalyco/opencode/commit/af61279cc079a90a911258eea4d20790a4ad2ac7
[license]: https://github.com/anomalyco/opencode/blob/af61279cc079a90a911258eea4d20790a4ad2ac7/LICENSE
[plugins]: https://opencode.ai/docs/plugins/
[agents]: https://opencode.ai/docs/agents/
[perms]: https://opencode.ai/docs/permissions/
[skills]: https://opencode.ai/docs/skills/
[mcpdocs]: https://opencode.ai/docs/mcp-servers/
[models]: https://opencode.ai/docs/models/
[supervisor]: https://github.com/anomalyco/opencode/blob/af61279cc079a90a911258eea4d20790a4ad2ac7/packages/core/src/plugin/supervisor.ts#L24-L114
[child]: https://github.com/anomalyco/opencode/blob/af61279cc079a90a911258eea4d20790a4ad2ac7/packages/core/src/tool/plugin/subagent.ts#L94-L161
[hooks]: https://github.com/anomalyco/opencode/blob/af61279cc079a90a911258eea4d20790a4ad2ac7/packages/core/src/plugin/hooks.ts#L15-L116
[policy]: https://github.com/anomalyco/opencode/blob/af61279cc079a90a911258eea4d20790a4ad2ac7/packages/core/src/permission/policy.ts#L71-L148
[outbox]: https://github.com/anomalyco/opencode/blob/af61279cc079a90a911258eea4d20790a4ad2ac7/packages/core/src/session/execution/subagent-report.ts#L74-L109
[skilltool]: https://github.com/anomalyco/opencode/blob/af61279cc079a90a911258eea4d20790a4ad2ac7/packages/core/src/tool/plugin/skill.ts#L45-L65
[mcplife]: https://github.com/anomalyco/opencode/blob/af61279cc079a90a911258eea4d20790a4ad2ac7/packages/core/src/mcp/lifecycle.ts#L13-L100
[resolve]: https://github.com/anomalyco/opencode/blob/af61279cc079a90a911258eea4d20790a4ad2ac7/packages/core/src/model-resolver.ts#L570-L622
[modeltools]: https://github.com/anomalyco/opencode/blob/af61279cc079a90a911258eea4d20790a4ad2ac7/packages/core/src/tool/model-policy.ts#L10-L39
[activation]: https://github.com/anomalyco/opencode/blob/af61279cc079a90a911258eea4d20790a4ad2ac7/packages/core/src/plugin.ts#L62-L170
[retry]: https://github.com/anomalyco/opencode/blob/af61279cc079a90a911258eea4d20790a4ad2ac7/packages/core/src/model-retry.ts#L11-L144
[ledger]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/references/upstreams.yaml#L553-L606
[definition]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/agents/definitions.ts#L120-L208
[coder]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/plugins/scrapyard-core/io.scrapyard.harness/agents/coder.md#L1-L42
[router]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/agents/tool-router.ts#L82-L280
[push]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/github/service.ts#L86-L103
[bus]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/plugins/src/index.ts#L44-L93
[access]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/plugins/integration-access.ts#L16-L114
[services]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/services.ts#L120-L211
[registry]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/plugins/src/agent-plugin.ts#L260-L330
[scheduler]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/agents/multi-agent.ts#L297-L389
[syhooks]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/hooks.ts#L36-L122
[skillsy]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/skills/runtime.ts#L23-L118
[skillread]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/plugins/src/agent-plugin.ts#L575-L607
[hub]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/mcp/hub.ts#L58-L154
[routes]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/model/router.ts#L19-L133
[preview]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/http/integrations.ts#L60-L141
[actual]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/agents/multi-agent.ts#L1475-L1664
[assembly]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/plugins/assembly.ts#L7-L75
[act]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/model/openai-agent.ts#L351-L417
[plan]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/model/openai.ts#L108-L162
[cancel]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/kernel/tests/kernel.test.ts#L51-L80
[queue]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/store/event-store.ts#L1483-L1523
[queuedtests]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/tests/planned-workflow.test.ts#L512-L598
[integrationtests]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/tests/integrations.test.ts#L37-L456
[plugintests]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/tests/plugin-capabilities.test.ts#L21-L136
[recipes]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/src/http/recipes.ts#L18-L142
[loadertests]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/plugins/tests/agent-plugin.test.ts#L140-L240
[recipetests]: https://github.com/u9401066/scrapyard-harness/blob/v0.56.0/packages/server/tests/integrations.test.ts#L464-L712
