---
name: lsp-verify
description: Check a file, changed files, or workspace for only actionable diagnostics, then apply deterministic rename, import, or quick-fix refactors.
license: Apache-2.0
compatibility: TypeScript and JavaScript support is in-process; other languages require an installed LSP provider.
metadata:
  tools: "lsp_check,lsp_refactor"
  diagnostic-diff: "enabled"
---

After any mutation, use `lsp_check` on modified files and focus only on newly introduced errors. For rename or organize-import work, call `lsp_refactor` instead of generating a broad patch. Include line, character, and a precise quick-fix title when a diagnostic offers multiple repairs.
