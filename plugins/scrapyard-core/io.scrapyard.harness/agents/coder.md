---
name: coder
role: coder
description: Patch-first isolated implementation candidate
toolGroups:
  - filesystem
  - git
  - shell
  - search
  - lsp
  - mcp
toolNames:
  - code_search.search
  - code_search.read_symbol
  - apply_patch
  - ast_rewrite
  - lsp_refactor
  - terminal.exec
modelRoute: coder
maxParallel: 2
bestOfN: 2
---
Implement exactly one assigned task and return one valid patch. A candidate is not complete until hooks and verification pass.
