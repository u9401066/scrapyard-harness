# 用操作流程核對移植功能

## [分段任務](long-running.md#分段執行與中斷復原)

| 使用情境                                               | 回歸編號                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| 逐步看見驗收條件，舊核准與未核准版本不能派工           | `gateway.decompose`、`gateway.approve`                                               |
| 重啟保留輪替順序、暫緩與復原結果                       | `gateway.slices`、`gateway.recovery`、`gateway.pause`                                |
| 計畫或相依目標開始前核對工作樹，重試保留上一步         | `gateway.boundary`、`gateway.goal.boundary`、`gateway.rollback`、`gateway.promotion` |
| 手機區分已復原和待核對，IDE 選單標示 Harness² 尚未提交 | `workflow.checkpoint`、`harness2.ide`                                                |

Web 與 VS Code 透過同一份工作流程資料讀取狀態。獨立 Orca 桌面外掛未新增重試控制。

## 從 Web 接續編輯器

| 使用情境                                                          | 回歸編號                                                                                               |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 已配對的 Orca 工作台或輕量聊天開啟同一對話，取消不影響核准        | `handoff.web`、`handoff.ide`、`connect.conversation`、`connect.deny`                                   |
| Web 與手機區分檢視對話、工作樹和失聯，切換對話清掉舊狀態          | `handoff.presence`、`ide.presence`、`ide.heartbeat`                                                    |
| 僅受信任工作樹能處理 IDE 請求，撤權、跨樹及不透明的指令動作均拒絕 | `ide.node`、`ide.boundary`、`ide.revoked`、`ide.paths`                                                 |
| 同一工作樹依工具、語言、閒置及心跳選擇節點，允許個別縮權          | `nodes.ide`、`nodes.language`、`ide.pool`、`ide.profile`、`nodes.plugin`                               |
| Web 指定診斷或同步，逾時與離線不轉派，防止重複套用                | `nodes.web`、`nodes.sync`、`ide.check`、`ide.pin`、`nodes.grant`、`nodes.current`                      |
| [跨對話節點中心](dispatch.md)與 IDE 權限                          | `fleet.web`、`fleet.server`、`fleet.lifecycle`、`fleet.guard`、`fleet.revocation`                      |
| 候選工作樹與提供者選擇                                            | `fleet.scope`、`fleet.provider`                                                                        |
| 髒文件、檢查點、重連與撤權                                        | `fleet.editor`、`fleet.postimage`、`fleet.pending`、`fleet.shared`、`fleet.expired`、`fleet.reconnect` |

整合重現方式見[連線指南](connect.md#對話與遠端工作樹)。待驗證桌面 URI 處理程式、實機 Remote SSH 和 IDE 在最近 50 則以前的訊息分頁。

## 從對話進入子代理

詳見[操作與資料範圍](agent-activity.md)。專案對話的派工與自主改進收件匣分開計算。

| 要核對的行為                                                   | 回歸編號                                              |
| -------------------------------------------------------------- | ----------------------------------------------------- |
| 由同一次實際派工找出四份探索摘要、兩個實作和兩次驗證           | `activity.dispatch`                                   |
| 原始順序、同時執行、跨對話隔離、重開後復原、上限與欄位過濾     | `activity.thread`、`activity.scope`                   |
| Web 與手機展開、空對話與較早訊息定位、只看一位、即時更新後返回 | `chat.agent.activity`、`test:orca:web -- … --measure` |
| IDE 從任務樹或主對話進入，更新或斷線後保留編輯內容             | `ide.agent.thread`、`ide.agent.activity`              |
| 維護者回放必須符合實際候選，未採用不能呈現已合併               | `improvement.replay`、`improvement.topics`            |
| 同時檢查語言與空白行標示                                       | `client.caption.replay`                               |

## 同一則回覆的程式碼

Web 和 VS Code 共用[圍欄解析與行數規則](../packages/client/src/code-fences.ts)。每個 CRLF、LF 或 CR 都結束一行，最後一段無換行的內容也算一行。空區塊是 0 行，只有一次換行的區塊是 1 行。尚未收到關閉圍欄時顯示目前已收到的內容。

| 使用者操作                      | 驗收方式                                                                                                            |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 對照兩端的語言與行數            | `client.caption` 涵蓋空字串、空白、連續空行與混合換行。                                                             |
| 在 Web 對話點選各區塊的複製按鈕 | `chat.fences` 經過聊天視窗與 Markdown 處理，逐段比對剪貼簿輸入，另檢查 HTTP 的複製事件。                            |
| 在 VS Code 對話檢視與複製       | `ide.fences` 在 Chromium 載入打包後的 Webview，量測 CR 分隔的兩行確實落在不同高度，逐段比對送往擴充套件的複製訊息。 |

兩端使用[同一份七區塊回覆](../packages/client/tests/fence-fixture.ts)。畫面以 LF 排版，複製時保留圍欄內的縮排、Tab、原始換行與末尾空白。驗收到瀏覽器剪貼簿 API、可寫入的複製事件或 VS Code 主機訊息。作業系統及貼上目標仍可能轉換換行格式。

## 輸出恢復

在主對話上方展開「單次輸出上限」查看最近一次規劃。Web 透過 SSE，VS Code 透過連線快照和精簡事件接收相同的數字欄位。一般聊天無需先綁定專案。側聊不改寫主對話的紀錄。切換對話時清空舊紀錄，回到原對話時從伺服器還原。詳情若顯示「已規劃」，請等候最終回覆或工具紀錄。

| 操作                                             | 回歸證據                                   |
| ------------------------------------------------ | ------------------------------------------ |
| 保留草稿、焦點、窄螢幕可讀性，失敗回覆不顯示殘片 | `output.web`、`context.planner`            |
| 在 IDE 重連與切換工作階段，保留側聊和原稿        | `output.ide`、`ide.side`                   |
| 同一對話與同一次執行核對重試，拒絕無效資料       | `output.transport`、`model.recoveryreport` |

在 320 和 390 CSS 像素的 Chromium 視窗，以合成對話和本機事件串流核對。兩個寬度都沒有水平溢出。獨立 Orca 瀏覽器模組與桌面版仍有各自的版本範圍。

## 自主工作者進度

[主題收件匣](improvement-inbox.md)以同一問題串連不同模型的試作。Web 的 `improvement.topics` 驗證桌機雙欄、手機切換、待審與失敗狀態、更新時保留焦點及草稿。VS Code 的 `ide.improvement` 確認逐題展開、文字紀錄與斷線清除。`improvement.threads` 與 `improvement.privacy` 保護跨端資料邊界。跨越最近 20 輪的索引、真人理解度與實機螢幕閱讀器仍待驗收。

`improvement.lanes` 覆蓋 Glimmer、Inkling、DS1214 接力、等待原因與待審工作。Web 及 Orca Web 共用進度元件，IDE 使用相同狀態映射。歷史資料未記錄行為結果時保持未知，單一壞檔只顯示缺口，來源或檔案身分不符時整份資料停用。

`glimmer.entry` 驗證桌面、窄螢幕、Ctrl+K 和原稿。只有設定回報來源才在已連線的工作區顯示捷徑。`improvement.timeline` 驗證最新一輪預設展開、階段與用量、未驗證標記、事件到達時的焦點與展開狀態。使用既有 SSE 的 `improvementAvailable`，不增加輪詢。另有[操作量測](tool-quality.md)覆蓋已發布的獨立 Orca Web 模組。尚待實機觸控及 Safari 驗收。

`improvement.web` 覆蓋桌面與手機的「收件匣 → Glimmer → 某一輪」，驗證 SSE 更新保留展開狀態、寬度與輸入草稿。`improvement.ide` 在沒有開啟對話時，透過真正的 Harness WebSocket 與模擬的 VS Code 主機檢查初始快照、變動通知與斷線重連後的補送。`improvement-feed.test.ts` 檢查私密欄位、替代連結、逾時與最近 20 輪上限。工作者資料只供檢視，操作核准仍留在原本對話。

更新上游時，先用固定版本比對使用者可以完成的操作，再確認 Scrapyard 如何保存資料、處理失敗及同步其他裝置。每一列列出已驗證的範圍。[移植紀錄](../references/upstreams.yaml)列出來源、契約、保留能力、缺口和測試。執行 `npm run ports:check -- --list` 可依 ID 找到對應測試檔。

## Harness² 的比較與審查

Web 與 Orca Web 共用「工作詳情 → 任務看板」。`harness2.web` 在窄螢幕檢查驗證未過、成本、寫回、策略未沿用、分支取消、重名與另取新名。`harness2.ide` 在已附加的 VS Code 查閱相同摘要。`harness2.report` 確保新的未完成試驗不會顯示前一輪寫回，回傳內容排除原始輸入與工作樹位置。Desktop 的獨立觀察面板目前未顯示此摘要。

## 目前有測試保護的操作

| 來源與行為                                                                                                                                                        | Scrapyard 的驗收條件                                                                                                                                                                                                   | Chromium 測試 ID                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 專案與獨立對話導覽                                                                                                                                                | Orca Web 與輕量版依明確成員連結顯示同庫不同專案，專案箭頭直達、排序、搜尋、收合及跨端刷新。讀取失敗使用未分組清單。定位目前對話與調整寬度僅在主工作台。獨立模組另跑 `test:orca:web -- <外部目錄> --measure-projects`。 | `catalog.projects`、`orca.navigation`、`work.navigation`、`work.navigation.promote` |
| [Orca Web 工作台](orca.md)                                                                                                                                        | 同一個輸入框來回切換，保留草稿。版本不合回退，核准前不能執行終端檢查。另以 `test:orca:web` 驗證獨立發行檔、雙設定檔待決同步、手機重載與真實工作樹 diff。缺口為實體手機鍵盤、Safari 與跨網路喚醒。                      | `orca.shell`、`orca.fallback`、`orca.console`                                       |
| [先聊天再加入專案](chat-to-project.md)                                                                                                                            | 無儲存庫時仍可建立工作。取消不寫入，確認前可挑選訊息，送出後保留原對話與草稿                                                                                                                                           | `desk.promote`                                                                      |
| [並排工具與快速操作](workspace-desk.md)                                                                                                                           | 保留對話及節點草稿、鍵盤與觸控搜尋、直達指定節點、確認後才重用流程                                                                                                                                                     | `desk.split`、`desk.commands`、`desk.jump`、`desk.mobile`、`desk.reuse`             |
| [Scrapyard 工作流程](workflow.md)                                                                                                                                 | 桌面及手機查看路線、分節點留草稿、暫緩、修改或撤回，派工競態保留未送出文字，重試可另加指引                                                                                                                             | `workflow.chart`、`workflow.lock`、`workflow.review`                                |
| [HF 草稿快取](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/lib/stores/composerDrafts.ts)                              | 切換對話後回到原稿。重試使用原訊息 ID。背景送出完成時保留新輸入的文字                                                                                                                                                  | `chat.drafts`、`chat.delivery`、`chat.retry`                                        |
| [HF 對話視窗](https://github.com/huggingface/chat-ui/blob/4c3e8dbcc6af77dea2f6703c0140349f194f4e61/src/lib/components/chat/ChatWindow.svelte) 與 Harness 即時事件 | 工具核准卡出現及消失時保留焦點、草稿和程式碼收合狀態。重開程式碼時仍能取得原文                                                                                                                                         | `chat.live`、`chat.code`                                                            |
| Harness 診斷                                                                                                                                                      | 展開才訂閱，收合就關閉連線                                                                                                                                                                                             | `chat.diagnostics`                                                                  |
| [Orca](https://github.com/stablyai/orca/tree/2ba765bc0ebedd4da8f090b03a5af4794e42ebc1) 待處理對話                                                                 | 用專案名或標題搜尋，篩出有待核准計畫或工具的對話。清單只新增計數，取消後即時更新                                                                                                                                       | `catalog.pending`                                                                   |
| [Orca 手機導覽與檔案選擇器](../apps/chat-ui/src/lib/orca-mobile/README.md)                                                                                        | 開啟執行控制、診斷或對話清單，返回後草稿仍在。搜尋組合與分解字元的檔名並保留原始路徑                                                                                                                                   | `mobile.shortcuts`、`mobile.restore`、`mobile.files`                                |
| Orca 手勢與鍵盤                                                                                                                                                   | 短拖曳保留面板，快速下滑可關閉。縮放時不把畫面高度差當成鍵盤                                                                                                                                                           | `mobile.drawer`、`mobile.keyboard`                                                  |
| Vibe Kanban 看板與 Harness 重試                                                                                                                                   | 從對話進入受阻任務，看到失敗原因。Plan 沒有重試按鈕，切到 Act 後只送出一次重試。完成後顯示驗證結果並停用重試                                                                                                           | `board.retry`                                                                       |
| [Orca 行內審查](https://orca.dev/docs/review/annotate-ai-diff)                                                                                                    | 同一份差異可選連續多行，切換檔案後回到草稿。可勾選同一 checkpoint 中不同檔案的評論，一次傳給目前對話的 agent                                                                                                           | `review.ranges`、`review.batch`                                                     |
| Harness 指示長度與失敗處理                                                                                                                                        | 顯示超過上限的字元數，阻擋送出。失敗時保留選取。其他人新加的評論須另行勾選                                                                                                                                             | `review.limit`、`review.batch`                                                      |

## 思考強度與本機內容

- `thinking.web` 從一般對話調整強度、加強下一回覆並保留草稿，沿用相同對話 ID。`context.planner` 檢查窄螢幕預留數字。正式 Orca 流程另核對伺服器規劃回條。
- `privacy.media` 保留本機附件，避免模型回答觸發外部媒體請求。自動搜尋 Hub 和託管工作流已移除。實際工作台測試對跨來源請求報錯。
- 尚待驗證各本機模型是否依模板落實推理強度。預留數字只代表規劃，最終用量依供應者回報。

## 上下文與工具證據

瀏覽器測試 `context.planner` 在 360px 的畫面核對輸入來源、輸出目標、會話上限、截斷原因及重新整理後額度歸零。伺服器只回傳當前對話的數字與分類，無需新工具權限。

在專案「任務看板 → 上下文」按需讀取數據，手動壓縮後重新整理狀態。瀏覽器測試 `context.web` 核對窄螢幕、錯誤、焦點與跨對話延遲回應，代理測試 `context.proxy` 檢查同源存取和允許回傳的欄位。詳見[桌面與手機圖解、證據期限和設定](context-compaction.md)。

## 附件與跨裝置草稿

![桌面對話與檔案預覽入口](images/chat-attachments.png)

<p>
<img width="306" src="images/chat-attachments-mobile.png" alt="手機版輸入區顯示兩份附件及換行後的完整提問">
<img width="311" src="images/chat-draft-mobile.png" alt="從另一個視窗讀取已存草稿，對照本機文字與伺服器版本">
</p>

1. 在 Web 輸入區按迴紋針或直接拖入、貼上檔案。點檔名可預覽，按叉號可移除。輸入提問後再送出。每則最多 4 個檔案，斜線指令和側問不收附件。送出前請自行排除敏感資料，檔名與私鑰格式檢查無法辨認所有機密。
2. 同頁切換對話保留最近 20 份本機草稿、附件及重試 ID。尚未送出的檔案只在該頁記憶體內，重整或關閉頁面後要重新選取。送出後逐字稿顯示檔名和大小。若原提問含附件，請編輯原提問並重新選檔，無法直接重新生成。
3. 要換裝置寫稿，在輸入區按「草稿」或筆記本圖示，再按「儲存文字草稿」。**同一台 Harness 上已配對的瀏覽器都可以讀寫這份文字。** 在另一端開啟同一對話，可選擇取代或附加至輸入區。傳送訊息不會清掉已儲存的版本，請視需要按「清除已存草稿」。
4. 若兩台裝置同時修改，後儲存的一端收到 HTTP 409。按「重新整理」比對兩份內容再決定要保留哪一份。清除也會遞增版號，舊裝置不能把先前的草稿直接寫回。撤銷裝置授權後無法再存取伺服器，已讀到本機的文字不會遠端抹除。

| 資料     | 契約及限制                                                                                                                                                                                   | 驗收                                                                                  |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 文字附件 | UTF-8，合計 12,000 字元及 48 KiB。一般聊天只在當次提供給模型，回答可能引用內容。專案規劃及後續指示可能保存文字，包含格式欄位的總長分別限 4,000 和 20,000 字元                                | `attachments.pick`、`attachments.paste`、`attachments.delivery`、`attachments.server` |
| 圖片     | 一般聊天限靜態 PNG、JPEG、WebP。每張 256 KiB，圖片合計 512 KiB，任一邊最多 4,096 像素。瀏覽器解碼預覽，伺服器檢查容器與尺寸，JPEG 和 WebP 不做完整像素解碼                                   | `attachments.images`                                                                  |
| 文字草稿 | SQLite schema 8 新增 `session_drafts`，每個對話一份，最多 16,000 字元。僅經專用端點 `GET/POST /v1/sessions/:sessionId/draft` 讀寫，請求帶 `version` 與 `content`。不加入歷史、清單及模型輸入 | `drafts.web`、`drafts.sync`、`drafts.access`                                          |

只有相容 OpenAI 圖片輸入的聊天模型才應在 Harness 設 `SCRAPYARD_MODEL_IMAGES=true`。預設停用。`/v1/models` 頂層的 `images` 供 Web 判斷。使用 `npm run start:web` 時 Web 預設請求上限為 1 MiB，會尊重既有 `BODY_SIZE_LIMIT` 設定。若自行啟動 adapter-node 或使用反向代理，請為 Base64 與 JSON 預留至少 1 MiB。

**實測紀錄**　從桌面切換至 360 像素寬時，輸入框曾裁切換行文字。`attachments.delivery` 現會在改變寬度後量測文字高度。另以隔離資料庫、兩個 Chromium 視窗、正式 Web 啟動程式和本機模擬模型端點測試草稿衝突，並送出兩張各 225,453 位元組的 JPEG 及一份程式碼。端點只在第一回合收到三個附件。這項檢查涵蓋傳輸，不評估模型看圖能力。

## 訊息分支

![新對話版面與訊息操作](images/chat-branches.png)

- 選取自己訊息下方的編輯圖示，按「帶到新草稿」。確認新文字後再送出。在來源對話已寫的草稿會留在原處。
- 按回答下方的「重新生成」，確認後只在新的一般對話向聊天模型重新提問。上文停在原提問之前，以訊息 ID 配對，避免把同時到達的另一段對話當成來源。模型失敗時可從錯誤回合另行生成。
- 按「建立分支」會複製到指定回合，沒有模型呼叫。三者複製最近 50 則內的可見文字，合計最多 64,000 字元。v0.24 起，在這段範圍之前的完整問答另保留最多 12 則有來源的短引文。原專案的檔案、工具、任務、權限與核准都留在原對話。需要程式工作區時另行加入專案。按「返回原對話」可定位出處。
- `branches.create`、`branches.access` 驗證不可見來源、重啟、跨對話、重送與複製失敗回復。`branches.web`、`branches.regenerate` 測試取消、斷線、手機及保留原稿。`chat.ime` 重現並防止中文輸入法按 Enter 選字時提早送出。測試使用隔離專案和本機模擬聊天端點。

### 分支導覽

在有分支的對話頂端開啟「分支導覽」，左側列出可見的相關對話，右側以原句顯示需求、決策、事實與來源序號。手機將清單放在引文上方。選取同一棵樹的另一段對話即可切換。一般聊天分支也可在這裡停用或恢復來源摘要。停用不會刪除已複製的近期訊息。設定發生衝突時按「重新載入摘要」再操作。

![分支樹和較早問答](images/context-tree.png)

<details><summary>手機版分支導覽</summary><img width="345" src="images/context-tree-mobile.png" alt="分支按鈕、引文與摘要設定"></details>

`context.tree`、`context.inherit` 覆蓋過期請求、來源可見性、各代切點、文字轉義、設定衝突、鍵盤操作及窄畫面。

## 整理對話

![從側欄開啟對話選單](images/chat-organize.png)

<details><summary>手機版對話清單</summary><img width="345" src="images/chat-organize-mobile.png" alt="手機在深色模式開啟對話選單"></details>

- **Web** 在對話旁按「⋯」更名或封存。開啟「已封存」後可還原，待核准篩選包含已封存對話。選擇對話仍會保留目前的輸入內容。名稱清空後按「儲存名稱」即可恢復自動標題。
- **VS Code** 在會話列按右鍵，使用標題列的封存篩選切換清單。一般清單也保留有待核准項目的封存對話。安裝 0.14.0 後使用。
- **驗收** 在 v0.19.0 找不到「對話選單」按鈕。現在由 `organize.web` 和 `organize.mobile` 保護選單、窄畫面及失敗保留輸入。伺服器以 `sessions.organize`、`sessions.sync` 測試裝置撤銷、重啟、WebSocket、SSE 和核准保留，`organize.ide` 透過模擬 VS Code 主程式與實際本機伺服器驗證。

## Web 工作區設定和側問

[操作圖解](workspace-settings.md)與[功能盤點](web-feature-inventory.md)記錄操作範圍及待補功能。下列 Chromium 測試配合實際伺服器的隔離測試。

| 使用者操作                                                         | 瀏覽器                                    | 伺服器                                                              |
| ------------------------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------------- |
| 搜尋外掛、取消或確認開關、重開與對話隔離。模型回覆期間撤銷工具權限 | `settings.plugins`                        | `integrations.access`、`integrations.plugins`、`integrations.goals` |
| 從手機看 Hooks、加入技能、確認 MCP 連線、限制搜尋和呼叫            | `settings.integrations`                   | `integrations.catalog`、`integrations.skills`、`integrations.mcp`   |
| 查看角色、模型路由、預覽及限制原因                                 | `settings.roles`                          | `integrations.models`、`plugins.scope`                              |
| 即時切換系統主題和訊息字級，瀏覽器拒絕儲存時仍能閱讀               | `settings.appearance`                     | 僅在瀏覽器保存                                                      |
| 攔截 /btw、無來源保留原稿、重試、續問、插入主草稿與共用紀錄        | `side.composer`、`side.empty`、`side.web` | `side.webapi`、`side.access`、`side.retry`                          |

## 在編輯器檢查外掛

VS Code 0.13.0 的 **Scrapyard: Inspect Agent Plugins** 透過 `plugins.inspect` 取得伺服器角色與一般任務路由。以 `plugins.ide` 測試取消、角色權限與不建立對話。以 `plugins.audit`、`plugins.verify`、`plugins.scope` 和 `mcp.filtered` 驗證宣告比對、整批拒絕、搜尋和執行權限。參見[外掛審查](agent-plugin-audit.md)。

## 首次連線

[配對前的安裝流程](connect.md) 由 `connect.web` 驗證配對頁的下載位置、VSIX 檔名、Web／Harness／Client／VSIX 版本組合、一般版與 Insiders 的連結和複製網址。`npm run release:verify` 另核對封裝內容，可指定部署目錄、執行中的 Server、資產雜湊及編輯器查驗。編輯器啟用狀態仍需由實際視窗確認。`connect.link` 拒絕夾帶權杖或其他參數的連結，使用者取消確認時保留原設定。`connect.tls` 以臨時憑證和實際 WSS 檢查指紋確認、授權與重新連線。`connect.ide` 確認共用入口開啟正確的 Web 網址。

## 專案管理

`environment.save` 與 `environment.plan` 驗證固定版本、切換基準、選擇性帶入各庫建置步驟。`environment.pins` 在伺服器重啟與版本變動後驗證儲存內容和過期請求。

在 HF 對話輸入區旁開啟 [Scrapyard 專案管理](project-workspaces.md)。原有加入專案按鈕保留。新增的能力由 Harness 伺服器與 Web adapter 提供。

- [新增與匯出專案](project-sources.md)由 `sources.add`、`sources.github` 核對資料夾選檔、帳號授權、預設私人、公開確認與清單刷新。伺服器 `sources.import`、`sources.access`、`sources.publish` 驗證路徑、跨裝置授權、過期、拒絕、快照與單次推送。真實公開讀取另在隔離環境測試。遠端建庫用替身，Git 提交與推送使用本機暫存庫。
- `projects.manage` 核對群組、同步前確認、單庫失敗重試、版本固定、草稿與對話 ID。
- `projects.setup` 在 360 px 寬的空目錄狀態檢查新增專案、複製用指令及環境指南。
- `projects.plan` 將建置建議接在原稿後面，沒有自動執行或送出。
- `environment.verify` 檢查 360 px 畫面的取消、離線失敗、單次下載許可及重試。`environment.runtime`、`environment.snapshot`、`environment.cache`、`environment.isolation` 涵蓋裝置撤銷、過期版本、快照、壞快取和容器限制。實際 Docker 驗證見[環境建置](project-workspaces.md#隔離驗證)。
- 後端以暫存 Git 儲存庫驗證上游變更、工作樹隔離、權限與群組重啟。尚未涵蓋跨儲存庫的原子提交與硬體手機驗證。

## 跨專案任務中心

[平台分工與驗證](platform.md)記錄桌機、手機及模型測試。下列流程只參考 Agent Orchestrator 的操作概念。

- `hub.web` 保留原草稿，按群組和狀態篩選，接收另一個工作階段的進度並跳到該看板。
- `hub.group` 在 360 px 寬的畫面預覽固定版本與目標，部分成功時沿用原識別碼重試未受理的 repo。
- `hub.ide` 從命令面板透過 WebSocket 開啟相同對話，取消或選取都不會送出核准。
- [七個伺服器案例](../packages/server/tests/task-center.test.ts)另驗證狀態排序、摘要邊界、工具核准、跨對話提示、背景規劃、重啟及工作樹隔離。

## VS Code 側邊對話

[Copilot Side Chat](https://code.visualstudio.com/docs/agents/run/sessions/manage-sessions#ask-side-questions) 的互動由 Scrapyard 以穩定版 VS Code API 實作。可從回覆按鈕、右鍵選取文字、命令面板或 `/btw` 開啟並排編輯器。主對話仍在回覆時，可針對已送出的問題開啟側聊。

| 驗證層                                                                                 | 保留的操作與邊界                                                                                       |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [Chromium／Webview](../packages/vscode-client/tests/side-webview.test.ts) · `ide.side` | 選取片段、忙碌時輸入 `/btw`、失敗沿用訊息 ID、保留後續輸入、答案附加到原稿並等待使用者送出             |
| [擴充套件主機模擬](../packages/vscode-client/tests/conversation.test.ts)               | 以 WebSocket 連到本機伺服器，檢查並排欄位、父子對話重開、切換對話後阻擋貼錯草稿                        |
| [伺服器](../packages/server/tests/side-chat.test.ts)                                   | 限已連線的主對話，核對來源片段，排除後來的訊息和隱藏活動。失敗可重試，重啟可還原，指令文字無法執行工具 |

側聊使用伺服器設定的對話模型，僅提供解說。模型最多收到來源回合往前 50 則可見訊息（24,000 字）、20,000 字側聊紀錄、選取片段（上限 4,000 字）與當次問題。完成的問答存在 SQLite 的 `side_chat_turns`，共用伺服器的存取範圍。關閉面板前尚未送出的草稿不會寫入資料庫。原生右鍵選單與分欄仍需在桌面版 VS Code 做實機驗收。

## 審查一批變更

1. 在「程式碼變更」選擇 checkpoint。按舊行或新行的行號，在同一個差異區塊選擇結束行。桌機也能按住 Shift 點選後面的行號。
2. 輸入評論，按「儲存評論」或 Ctrl／⌘ + Enter。Esc 取消編輯。每個檔案可暫存一則未儲存的評論。
3. 切到下一個檔案繼續評論。展開「審查評論」逐項勾選或全選。按「傳送」後，Harness 收到一筆包含 checkpoint SHA、路徑、舊／新行號和內容的指示。個別評論仍可單獨傳送。
4. 「傳送」沿用目前對話的 steering 權限，沒有核准計畫、執行 patch 或整合分支的效果。已儲存的評論保留在原 checkpoint。選取範圍不會跨 checkpoint 或對話。
5. 若送出後斷線，在同一分頁重試即可。重新整理後請勾選原本的評論，順序不限。分頁只暫存對話、checkpoint、評論事件與批次識別碼，不儲存評論文字。若瀏覽器停用分頁儲存空間，請在重新整理前重試。收到回執後再勾選相同評論會送出新的一批。

`review.batch` 與 `review.idempotent` 驗證伺服器只接受與所選評論一致的指引。批次沿用 20,000 字元上限。相同對話中的同一批次只能寫入一次，agent 已讀取指引或服務重啟後仍會回覆原本的指引 ID。沿用同一批次識別碼更換 checkpoint、評論或內容會收到 HTTP 409。單則評論與一般指引維持原先的傳送方式。

## 已知差距與下一輪驗收

| 尚未涵蓋                              | 下一輪應能重現的操作與邊界                                                                                  |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 看板拖曳改派                          | 目前由伺服器狀態決定分欄。加入拖曳時，驗證相依關係與操作權限，拒絕時保留原狀態                              |
| HF 進階附件與草稿                     | 跨裝置限文字。附件重新下載、圖表與引用仍需讀取權限、到期和刪除規則，並測試撤銷後無法取回。                  |
| Orca 評論討論串、解決狀態與改版後定位 | 新的 checkpoint 到達後，能追蹤仍未解決的評論。無法唯一對應時保留原錨點，新增事件記錄狀態，保留事件歷史      |
| 跨裝置查詢批次傳送紀錄                | 目前重試識別碼保存在原分頁。另一裝置尚無法直接查詢特定批次是否已送達，需先核對對話紀錄。                    |
| IDE 原生評論與目標 agent 選擇         | VS Code 目前能看同一份 diff。未來要驗證兩端在相同 SHA 顯示同一串評論，並限制可選的 agent 屬於同一個工作階段 |
| 原生手機功能                          | 目前是手機 Web。iOS、Android 裝置上的鍵盤、安全區、背景回復與通知需要實機驗證                               |

## 每次更新上游

1. 在來源表核對版本、授權和所選檔案，再比較上游呼叫端、狀態儲存、快捷鍵與錯誤處理。將新發現的差距記到上表。
2. 先寫可以重現缺口的操作測試，再修補 adapter。涉及儲存或權限時，另補 [Harness 整合測試](../packages/server/tests/workspace-review.test.ts)。
3. 新增必須保留的行為時，將測試名稱以 `[功能ID] ` 開頭，登記在 [完整測試檢查器](../apps/chat-ui/scripts/port-coverage.ts)。在來源清單對應的 `capabilities` 登記 ID。修補既有缺口時，在 `gaps` 的原紀錄用 `closed_by` 指向對應能力。移動或重新命名測試時沿用 ID。
4. 在 [選測規則](../scripts/staged.mts) 補上受影響的路徑與 ID。暫存變更後執行 `git hook run pre-commit`。本機平常跑核心 smoke 與受影響的流程，發版時檢查全部登記的 ID。漏跑、跳過或刪除必要案例時，檢查器會列出缺少的 ID。版本升級仍需人工對照上游新增的功能。

## 實驗室

「工作區設定 → 實驗室」由 `lab.compare` 驗證移除試算不送出變更，讀取與寫入舊問答偏好必須對應目前對話和版本。`context.eval` 核對 Web 表格與離線三條件重播。待補多模型重複試驗和分層成本比較。

0.33 在實驗室依角色與策略分組，`assembly.trace`、`assembly.receipt` 和 `lab.compare` 核對重啟、錯誤提示及真實回報的分母。未提供費用的步驟不當成零。

## Agent 組裝圖

[啟動條件與執行證據](plugin-activation.md)由 `recipes.conditions` 保護，包含設定角色和任務、檢視生效差異、取消或還原草稿、分開顯示預覽與最近送模工具。伺服器以 `recipes.activation`、`recipes.reads`、`assembly.limit` 核對權限、選用上限和重啟。

[桌面、深色與行動版圖解](agent-assembly.md)。`assembly.graph` 覆蓋未知元件、動態連線、角色與核准後更新，`assembly.compare` 覆蓋無寫入試算，`assembly.probe` 核對圖中離線搜尋資料。窄螢幕用雙欄清單和可返回的詳情。仍待補每個外掛的配對任務與逐個驗證員的獨立統計。

## v0.35.0 專案配方

[桌面與手機步驟](agent-builder.md)涵蓋從組裝圖選設定、分享至另一個對話、比較角色工具與確認。編輯和刪除在 Web 進行，VS Code 可直接開啟同對話的管理頁。尚無跨專案匯入。

| 流程    | 回歸 ID 和驗收                                                                                                                              |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Web     | `recipes.web` 核對取消、確認、刪除、窄螢幕和草稿。 `recipes.stale` 拒絕過期寫入。 `recipes.proxy` 檢查同源、對話與欄位。                    |
| VS Code | `recipes.ide` 用模擬的 VS Code API 和真實 Harness WebSocket 載入從 HTTP 儲存的配方，取消不寫入，核准後同步。                                |
| 伺服器  | `recipes.atomic` 注入寫入失敗、重啟並核對私有記憶設定。 `recipes.scope` 隔離專案，拒絕額外權限。 `recipes.catalog` 核對目錄更動與名稱限制。 |

### 核准與複製工作樹

看板的「複製工作樹與計畫」保留檔案快照與計畫，重新核准才執行。成對測試為 `board.retry`、`workflow.forkreview`。訊息分支只複製對話脈絡，重用流程另從目前版本建立。

### 專案工作

「任務中心 → 專案工作」支援持久專案、固定成員與驗收條件，逐庫送出和接手。Web `work.ui`，伺服器 `work.identity`。見[定義與操作](project-model.md)。

| 版本 | 操作                                                   | 回歸案例                                    | 功能邊界                                   |
| ---- | ------------------------------------------------------ | ------------------------------------------- | ------------------------------------------ |
| 0.45 | 保存及重跑驗證環境                                     | `work.ui`、`work.environment`               | 隔離容器跑固定基準 commit                  |
| 0.46 | 設定僅供比對，VS Code 對照本機檔案                     | `work.access`、`work.local`                 | 暫存文字快照，無雙向檔案同步               |
| 0.47 | 等待前置庫交付後再規劃，跨庫驗收                       | `work.order`、`work.handoff`                | 人工確認，不自動合併                       |
| 0.48 | 在 GitHub 安裝 App，瀏覽器連結後預覽 Issue 或 PR       | `work.device`、`work.github`                | 只分享已確認的網址與狀態。遠端寫入另行核准 |
| 0.49 | 待核准時選擇 Agent 配方、工具與執行策略                | `work.agent`、`work.compose`                | 主機控制模型路由。另需核准計畫             |
| 0.50 | 依驗收搜尋工作，從對話返回所屬工作，區分步驟完成及封存 | `work.order`、`hub.archived`、`hub.archive` | 已封存的待決事項仍可見                     |

- v0.51.0 側欄直達跨庫專案與收件匣，來源管理另有入口。 [操作與限制](workspace-desk.md)。

- v0.52.0 計畫核准回到對話內，保留真實訊息、分支操作和個別工具授權。 [操作與限制](workspace-desk.md)。

- v0.53.0 將四種工作檢視集中到一個面板，核對預期條件與已執行的基準檢查。 [操作與限制](workspace-desk.md)。

- v0.54.0 同一份已授權目錄支援五類能力搜尋，設定依組裝、權限與偏好分組。 [操作與限制](workspace-desk.md)。

- v0.55.0 手機同屏審閱需求與核准，流程與驗證之間可保留草稿。Web 和 VS Code 使用同一套對話標題。 [操作與限制](workspace-desk.md)。
- v0.55.1 `desk.approval` 以 320、360、390 px 重測需求與核准動作的位置。[螢幕量測](workspace-desk.md#小螢幕修正-v0551)

## v0.58.0 計畫審閱

Web 的 desk.approval 與 IDE 的 ide.side 驗證核准按鈕帶入當次計畫的 planSeq。HTTP 和 WebSocket 拒絕漏傳或過期的決定，版本衝突保留等待狀態。自訂客戶端需同步更新。[自我改進實測和上線範圍](self-improvement-0.58.md)

## Orca Desktop 唯讀面板

[三個專案與安裝](orca.md) · 配對、原對話連結與範圍用 observer.pair、observer.client、observer.scope、observer.ide 驗證。桌面互動測試在 adapter 內。純 orca serve 和手機尚未驗證。

## Orca 原生 Agent Chat

獨立 fork 以一般 ACP 啟動 CLI。聊天、明確指定專案、跨端審核、已核准的工作和裝置內重連由 `acp.grant`、`acp.boundary`、`acp.roundtrip`、`acp.cancel` 和 `acp.edit` 保護。Adapter 的 `adapter.acp` 用真實子程序驗證交接。[Linux 桌面實測](orca-luna.md) 包含重啟後原 ID 及檢查點。跨裝置換發、附件、桌面自行核准和手機均未開放。

## 任務看板的目標驗證者

Web 和 Orca Web 的「任務看板 → 目標與驗證」從 Server 取得目前可用的驗證者，只顯示公開名稱。專案角色撤回後須重新選擇。無可用驗證者時保留暫停和停止操作。`goals.web` 及 `gateway.goal.catalog` 驗證提交的名稱、待核准限制及無效定義。`recipes.project` 和 `recipes.boundary` 比較 Web、IDE 共用配方與實際派工邊界。VS Code 仍沒有對等的完整目標編輯器。

### 複製操作測量

[105 筆 Chromium 操作](evidence/fences-v0.73.0.json)使用合成對話，七種區塊各五輪。每輪有背景刷新和兩個待決按鈕。計時從 Playwright 要求點擊到瀏覽器或 IDE 替身收到精確字串，包含自動捲動。零次誤按、誤送核准或遺失草稿。未量測真人定位、作業系統貼上和已啟用的實體 IDE。

| 用戶端                | 逐字相同 | 中位毫秒 | P95 毫秒 |
| --------------------- | -------: | -------: | -------: |
| Web 1280 × 900        |    35/35 |    38.46 |   105.31 |
| Web 390 × 844         |    35/35 |    38.27 |   235.25 |
| IDE Webview 420 × 850 |    35/35 |    28.27 |    29.74 |

失敗基準為 9a336e0。最小輸入是以 CR 分隔的完整程式碼圍欄。IDE 原先只辨識 5/7 個區塊，Web 會遺失結尾換行。中間修正版可複製但把兩行擠成一行，現在同時驗收 DOM 文字的位置及剪貼簿內容。

### 逐回合核對組裝

`assembly.history.web` 和 `assembly.history.ide` 從真實控制項或 IDE 命令讀取目前對話，驗證分頁、舊快照和錯誤歸屬。伺服器以 `assembly.history`、`assembly.withdrawal` 保護連續相同選取、工具上限、撤權後不可執行與跨對話隔離。

## v0.79 混合來源專案管理

操作與雙裝置驗收見[專案管理](project-hub.md)。信任邊界與上限見[來源設定](project-sources.md)。

| 能力                                        | 回歸識別碼                                                                                                         | 限制                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| 專案導覽、平台篩選、編輯、衝突及固定成員    | `projects.origin`、`projects.providers`、`projects.hub`、`work.edit`                                               | 未辨識主機只列為其他遠端，清單不觸發網路抓取 |
| 本機匯入、GitHub 與 GitLab 連接、預覽與回選 | `sources.add`、`sources.github`、`sources.gitlab`、`sources.boundary`                                              | 重新掃描可單獨重試。帳號授權按平台分開       |
| GitLab 的 IDE 核准與隔離 Git 操作           | `sources.gitlab.ide`、`sources.gitlab.access`、`sources.gitlab.clone`、`sources.gitlab.publish`、`sources.secrets` | 個人空白新庫，沒有群組建庫或覆寫             |
| 轉為多庫工作、選擇性 README 及同一對話      | `desk.promote.multi`、`work.promote.multi`、`work.promote.membership`                                              | 最多 19 個協作庫。預設僅供參照               |
| 選題負載、候選優先及跨版統計                | `improvement.budget`、`improvement.rotation`、`improvement.feed`                                                   | 介面只讀，待測數不等於通過數                 |

## v0.84.0 · 本機選題與單檔試作

Web 與手機的模型狀態面板、VS Code 排程區及文字報表共用最近可見收據的統計。空分母顯示尚無，已知越界原因只顯示分類。對照 [驗收說明](local-quality.md) 和 improvement.quality、improvement.outcomes、ide.improvement。
