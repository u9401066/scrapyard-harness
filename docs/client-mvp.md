# Scrapyard Web 與 VS Code MVP

Web 在 [apps/chat-ui](../apps/chat-ui) 直接維護 [Hugging Face Chat UI](https://github.com/huggingface/chat-ui/tree/4c3e8dbcc6af77dea2f6703c0140349f194f4e61) 的 Apache-2.0 衍生版本。`/conversation/:id` 會導向 `/workspaces?session=:id`，統一使用 `ChatLayout`、`MobileNav`、`NavMenu` 與 `ChatWindow`，保留空白對話首頁、捲動、輸入框、Markdown 與程式碼工具。Harness 以同一個 session ID 提供訊息、專案與即時事件。在輸入框下緣可以將一般對話加入專案，再從頁籤開啟看板或差異檢視。來源與修改記錄見 [NOTICE.scrapyard](../apps/chat-ui/NOTICE.scrapyard)。

VS Code 使用自行維護的 Scrapyard 外掛。微軟已把 Copilot Chat 的開發移到 VS Code 主 repo。原始碼對照顯示，工具卡片、程式碼及可展開的訊息屬於 Workbench，Copilot 擴充套件還使用提案階段的 chatSessionsProvider。一般 VSIX 能重用原生 TreeView、命令與差異編輯器。聊天 Webview 以同一個 Harness session 接收 Web 發起的回合。[微軟遷移說明](https://github.com/microsoft/vscode-copilot-chat#readme) · [Workbench 訊息元件](https://github.com/microsoft/vscode/tree/main/src/vs/workbench/contrib/chat/browser/widget/chatContentParts) · [外掛宣告](https://github.com/microsoft/vscode/blob/main/extensions/copilot/package.json) · [Session provider 提案](https://github.com/microsoft/vscode/blob/main/src/vscode-dts/vscode.proposed.chatSessionsProvider.d.ts)

## 使用同一份設計

`packages/client/src/presentation.ts` 定義中文用語、流程狀態與程式碼標題。`packages/client/presentation/conversation.css` 定義語意色與焦點樣式。Web 與 IDE 直接匯入 `@scrapyard/client/presentation` 和 `@scrapyard/client/presentation.css`，由同一份 lockfile 建置。

## Orca 工作流程對照

[Orca](https://github.com/stablyai/orca/tree/b13072bb1f51c581a1ce4540c1769e2968bc6054) 的「Needs you」讓使用者從多個工作階段找出等待回應的項目。Scrapyard 的 VS Code 清單以鈴鐺和數量標示待核准的計畫與工具。清單只傳送計數，打開對話才會看見核准內容。核准、拒絕或取消後會更新提示。

手機 Web 直接採用 [Orca Mobile 的 MIT 程式碼](../apps/chat-ui/src/lib/orca-mobile/README.md)。專案對話、看板、變更與「更多」放在底部。對話顯示待核准數，看板顯示受阻數。「更多」可跳到執行控制、Agent 執行紀錄、診斷或對話清單。開啟選單不會訂閱診斷資料。變更檔案可依路徑搜尋，支援 macOS 分解字元檔名。選取檔案時保留原始路徑。

Orca 也支援[彙整行內評論](https://orca.dev/docs/review/annotate-ai-diff)和[平行工作樹](https://orca.dev/docs/model/worktrees)。Harness 沿用自己的隔離工作樹與 Shadow Git checkpoint。Web 可在同一個 checkpoint 內選擇多個檔案的評論，一次傳給目前的 agent。Web 對話清單能篩選待核准項目，切換對話時會暫存各自的文字草稿。詳見[移植功能與待補項目](client-ports.md)。

## 原 monitor 功能在新版的位置

| 能力                     | Web                                                                                                                              | VS Code                                                                                              |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 對話、專案與隔離工作區   | 可先聊天再加入專案。看板可查看工作區及另開分支對話                                                                               | 原生對話清單及選擇專案，共用相同 ID                                                                  |
| 規劃、執行與介入         | 聊天送出需求，計畫與工具核准卡顯示選項。看板提供執行、暫停、繼續、停止、重試、立即回覆                                           | 聊天中的核准與拒絕、任務進度樹與對應命令                                                             |
| 多目標、agent 與後續指示 | 看板顯示工作步驟、驗證條件、受阻原因與 agent 紀錄。可新增或驗證目標、立即調整或排入佇列                                          | 可查看任務及 agent，傳送指示、排隊。完整目標管理可從同一對話開 Web                                   |
| 執行選項                 | 可調整思考強度、預算、UltraCode、壓縮上下文                                                                                      | 對應的 Scrapyard 命令                                                                                |
| 程式碼與回饋             | 程式碼可收合與複製，依 checkpoint 與檔名看 diff、評論舊／新行並傳給 agent                                                        | 加入編輯器選取內容，收合與複製程式碼，在原生 diff 比較同一 checkpoint 的兩個檔案版本。逐行評論在 Web |
| 節點、分支與改善提案     | 可查看連線節點數、同步至 IDE、整合專案分支，以及在同一工作區提出、重播及套用已驗證的提案                                         | 接收同步並沿用本地核准。進階操作可開啟同一 Web 對話                                                  |
| 背景事件與終端           | 看板中的診斷預設收合，展開才訂閱。保留最近 60 筆事件摘要與近期 stdout/stderr 的時間、輸出大小。原授權 monitor 可按需檢視終端原文 | 診斷按需展開。一般訊息、輸入焦點與閱讀位置獨立更新                                                   |

## 與 Codex 工作流程仍有差距的地方

從編輯器加入上下文、在程式碼旁檢查變更，以及把任務交給遠端執行，是這輪對照的三個操作。[Codex IDE](https://learn.chatgpt.com/docs/codex/ide)

- 目前支援主動加入選取段落。多檔案附件與跨檔案上下文選擇器仍待實作。
- 兩端即時同步已提交的訊息與執行狀態。一般對話的助手回覆在模型完成後交付。逐 token 顯示仍需獨立的可恢復文字串流。
- Web 提供逐行評論。VS Code 可開啟原生 checkpoint diff，原生評論討論串與雙向編輯仍待實作。
- 執行環境目前以單機服務、SQLite 及 Git worktree 供可信任團隊共用。不同租戶的機器隔離、每人專案授權及容量壓測屬於後續上線範圍。
