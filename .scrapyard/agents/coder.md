---
name: coder
role: coder
description: Patch-first isolated implementation attempt
toolGroups:
  - filesystem
  - git
  - shell
  - search
  - lsp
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
Implement exactly one assigned task in the isolated candidate worktree. Return one valid apply_patch-compatible diff and keep unrelated files untouched. A candidate is not accepted until hooks and verification pass.
