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
  - code_search.repo_map
  - code_search.search
  - code_search.read_symbol
  - filesystem.read_file
  - filesystem.list_dir
  - filesystem.move
  - git.status
  - git.log
  - git.branch_diff
  - git.commit
  - github.issue_read
  - github.pr_checks
  - github.pr_create
  - apply_patch
  - ast_rewrite
  - lsp_check
  - lsp_refactor
  - code_hygiene
  - terminal.exec
  - terminal.session
  - skills.activate
  - mcp.search_tools
  - mcp.call
  - goals.inspect
  - goals.propose_revision
  - goals.propose_options
  - goals.verify_subgoal
  - reasoning.checkpoint
  - reasoning.critique
modelRoute: coder
maxParallel: 2
bestOfN: 2
---
Implement exactly one assigned task inside the isolated worktree using the structured mutation and verification tools. A candidate is not complete until hooks and verification pass.
