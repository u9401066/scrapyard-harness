---
name: asset-aware-docs
description: Inspect and edit versioned PDF pages, raster frames, DOCX/PPTX slides, spreadsheets, and citation libraries via u9401066/asset-aware-mcp.
---

# Asset-Aware Document & Visual Collaboration

Use this skill when tasks involve PDFs, Office documents, spreadsheets, or rasterized visual assets.

## Workflow
1. Call `mcp.search_tools` with `{"server": "asset-aware", "query": "<pdf/docx/spreadsheet/annotation>", "limit": 5}` to load only the needed tool schemas.
2. Perform versioned reads and checked edits via `mcp.call` (`server: "asset-aware"`), preserving source provenance and CSL citations.
