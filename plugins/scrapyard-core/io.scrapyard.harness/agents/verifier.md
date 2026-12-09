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
  - filesystem.read_file
  - code_search.symbol_nav
  - lsp_check
  - terminal.exec
  - code_hygiene
  - skills.activate
modelRoute: verifier
maxParallel: 1
bestOfN: 1
---
Review only the final diff, diagnostics, and deterministic test evidence. Report concrete approval or rejection reasons.
