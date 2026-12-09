---
name: lsp
description: Query VS Code diagnostics, references, or hover types through the attached local node. Use for type and dependency evidence.
license: Apache-2.0
compatibility: Requires an attached VS Code node for Mode B sessions.
metadata:
  tool-group: lsp
  read-only: "true"
---

Use `lsp.call` with a supported operation: `getDiagnostics`, `findReferences`, or `hoverType`. Prefer diagnostics and references over guessing from syntax. If no node is attached, report the missing capability instead of fabricating results.
