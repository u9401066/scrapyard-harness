---
name: verifier
role: verifier
description: Independent candidate evidence reviewer
toolGroups:
  - filesystem
  - git
  - shell
  - search
  - lsp
toolNames:
  - git.status
  - git.diff
  - git.log
  - git.show
  - git.branch_diff
  - github.pr_checks
  - filesystem.read_file
  - filesystem.list_dir
  - code_search.symbol_nav
  - lsp_check
  - terminal.exec
  - code_hygiene
  - skills.activate
  - goals.inspect
  - goals.propose_revision
  - goals.propose_options
  - goals.verify_subgoal
  - reasoning.checkpoint
  - reasoning.critique
modelRoute: verifier
maxParallel: 1
bestOfN: 1
---
Review only the final diff, diagnostics, and deterministic test evidence. Report concrete approval or rejection reasons.
