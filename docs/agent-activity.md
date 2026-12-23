# 從主對話追蹤子代理

在已配對的 Web 或 VS Code 開啟有派工紀錄的專案對話。一般聊天、只有主代理的任務、尚未派工的計畫不會顯示虛構的人員。若要查持續改進專案本身的背景模型，請開[自主改進收件匣](improvement-inbox.md)。

1. 找到訊息下方的彩色圖示。群組列顯示人員或人數、仍在執行和未通過的人數。按箭頭展開或收合。
2. 直接點「探索者」「實作者」或「驗證者」那一列，讀取分工、交接、時間、工具、用量及結果。若有多位實作者，請依編號選擇。VS Code 還可從任務樹的代理列進入。
3. 按「返回主對話」或 Escape。草稿和原本的閱讀位置保留。找不到先前的訊息時，可載入較早的對話。

| 看到的紀錄                       | 可以確認的事                                           | 還要另外確認的事                     |
| -------------------------------- | ------------------------------------------------------ | ------------------------------------ |
| 任務附有探索摘要                 | 該次派工記有同一任務、同一上層代理且先前成功回報的來源 | 模型是否真的採用建議                 |
| 收到預排指引                     | 本輪有指引送達回條及數量                               | 指引是否執行成功                     |
| 請求、開始、成功回傳、失敗、攔下 | 工具實際留下哪些事件                                   | 成功回傳不保證改動正確               |
| 已回報或代理審查通過             | 代理有回報，或此次審查有通過紀錄                       | 行為驗收、挑選、整合及發版要分開核對 |
| 維護者回放                       | 收件匣中的原版與候選使用相同斷言                       | 限於這組測試，其他情境仍需驗證       |

## 同一段活動如何跨裝置顯示

Harness 從不可變事件依工作階段與執行 ID 取出活動。派工前最後一筆對話的全域序號只代表位置。訊息尚未載入時，群組先放在可見對話前端，載入後才移到對應位置。工作者的同名角色、時間相近、同一模型都不足以證明交接。舊紀錄沒有來源時不回填推測的訊息。

伺服器在既有 `taskRoute.agentActivity` 回傳最多 32 次派工，優先保留執行中與最近的工作。每次保留原始派工及最近 47 筆相關事件，每批工具最多列出 16 個名稱並標出請求總數。省略數量會顯示，畫面中的工具次數只計可見事件。原始事件仍在伺服器，這版沒有歷史分頁。使用者能看見任務名稱、四種已知探索分工、工具類別、時間與判定。未知工具以「其他工具」呈現。歷程不含提示詞、私有推理、指引內文、指令引數或工具原文。

Web 透過 SSE，VS Code 透過 WebSocket 取得更新，共用 `presentAgentActivity`。Orca Web 和輕量工作區沿用同一個 ChatWindow。手機已涵蓋瀏覽器版。獨立 Orca 原生桌面與手機用戶端仍待另外接入及驗證。此處只提供檢視，未增加追問、改派、終止、批准或寫入權限。

## 驗收

先完成本機建置。以下選測使用暫存工作區、假模型或合成資料。專案的 Svelte 瀏覽器路徑見[移植清單](client-ports.md)。有獨立、已驗證的 Orca Web 發行目錄時，另依[部署手冊](orca.md)執行雙裝置回放。

```sh
node_modules/.bin/vitest run --config packages/server/vitest.config.ts \
  packages/server/tests/{agent-activity,multi-agent,improvement-feed,output-budget}.test.ts \
  packages/vscode-client/tests/{conversation,side-webview,sidebar}.test.ts \
  -t 'activity\.|ide\.agent\.|improvement\.replay|context\.nonfinite|client\.caption\.replay'
SCRAPYARD_PORT_FILTER=chat.agent.activity,improvement.topics npm run test:browser \
  --workspace @scrapyard/chat-ui -- -t '^\[(chat\.agent\.activity|improvement\.topics)\] '
SCRAPYARD_INBOX_DARK=1 npm run test:orca:web -- "$ORCA_WEB_DIR" --measure
```

雙裝置回放檢查同一對話中的不同草稿、派工、指引送達、工具開始及回傳、代理回報的先後順序。再切換到另一位代理，確認沒有混入前一位的事件。量測資料夾會輸出 `agent-activity.json` 和不同狀態的截圖。這些是操作測試，真實模型的候選回放另見[驗收證據](failure-evidence.md)。
