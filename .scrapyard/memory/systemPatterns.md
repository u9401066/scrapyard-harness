# Scrapyard 系統原則

- TypeScript 與 ESM 為主，VS Code 的 extension host 使用 CommonJS bundle。共用傳輸型別放在 `@scrapyard/protocol`，兩端的狀態文字與視覺規則放在 `@scrapyard/client`。
- Web 透過 SSE、VS Code 透過 WebSocket，共用同一個對話 ID。伺服器持有 SQLite WAL、不可變事件與 Shadow Git checkpoint，所有寫入都經過 PLAN／ACT、隔離工作樹、權限與 hook。
- 每次派工建立限定權限的外掛匯流排。子代理交接只傳遞可驗證的任務產物，透過 scrapyard-toon 在模型邊界編碼一次。原始事件、授權及原生工具參數維持型別。
- 指引在派工前按節點與角色交付，不能賦予工具權限。重用計畫與分支快照分開，計畫重用需重新核准。
- 每個移植保留來源、契約、能力、缺口與回歸案例。保留失敗與重試的差異，先重現、再修補。Harness 本身的自我修改需經過提案、重播、驗證及明確套用。
- 每次可用里程碑同步 Server、Client、Web、VSIX 與專案記憶。先本機驗證，再發布單一標籤與對應檔案。服務和編輯器各自驗證，保留上一版與可還原的備份。
- 專案來源由人工操作，與模型的 github 工具隔離。主機 gh 授權、裝置配對、PLAN／ACT 及單次發布核准分開。僅輸出核對過的快照，拒絕改動既有遠端。
