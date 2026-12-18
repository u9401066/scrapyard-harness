# 可展開的上下文

## v0.28 先看摘要

在工作樹的 `scrapyard.manifest.yaml` 指定以下設定，新啟動的程式角色才會採用。

```yaml
context_management:
  mode: brief
  brief_min_chars: 3200
```

內部 `scrapyard-context` Agent Plugin 定義範圍，Server 實作政策，`scrapyard-toon` 編碼。只有已授權、成功保存且足夠長的完整純文字讀檔會先顯示標題和原句。指定行、指定搜尋詞、失敗和無法保存的結果沿用原機制。「保留細節」略過首讀摘要。可設 `sliding` 回到逐輪縮減。

模型透過既有 `filesystem.read_file` 指定 `path` 為證據 URI，另帶 `query` 或 `offset` 與 `limit`。結果附加於後，工具資料保留原順序及型別。檔案證據只限同角色、執行、工作樹及權限，最多 30 分鐘、每次執行 32 份合計 1 MiB。變更前須重新讀取現況。參考 [CADOC](https://arxiv.org/abs/2609.37012v1) 的卡片設計，未複製論文或其他專案程式。
