---
name: code-mutate
description: Perform atomic fuzzy patches or cross-file AST rewrites with checkpoint, formatter, and diagnostic-delta hooks. Use instead of ad-hoc file writes.
license: Apache-2.0
compatibility: Requires ACT mode and a Coder role.
metadata:
  tools: "apply_patch,ast_rewrite"
  atomic: "true"
---

For one file use `apply_patch` with the exact target and a SEARCH/REPLACE hunk. Add `targetSymbol` only when repeated text could match more than one location. Use `ast_rewrite` for the same syntax change across a bounded glob, and set `dryRun: true` when the impact is uncertain. Treat any newly introduced diagnostic as a blocker and call `lsp_refactor` or revise the patch.
