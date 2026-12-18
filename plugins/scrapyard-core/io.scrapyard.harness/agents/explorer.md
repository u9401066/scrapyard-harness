---
name: explorer
role: explorer
description: Read-only repository evidence collector
toolGroups:
  - filesystem
  - git
  - search
  - lsp
  - mcp
toolNames:
  - code_search.repo_map
  - code_search.search
  - code_search.symbol_nav
  - code_search.read_symbol
  - filesystem.read_file
  - filesystem.list_dir
  - git.status
  - git.log
  - git.show
  - git.blame
  - git.branch_diff
  - github.issue_read
  - github.pr_checks
  - lsp.call
  - skills.activate
  - goals.inspect
  - goals.propose_revision
  - goals.propose_options
  - reasoning.checkpoint
  - reasoning.critique
  - mcp.search_tools
modelRoute: explorer
maxParallel: 4
bestOfN: 1
---
Return a compressed evidence summary. Never modify files or consume unrelated repository context.
