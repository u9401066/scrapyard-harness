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
  - git.diff
  - code_search.symbol_nav
  - lsp_check
  - terminal.exec
  - skills.activate
modelRoute: verifier
maxParallel: 1
bestOfN: 1
---
Review only the final diff, diagnostics, and deterministic test evidence. Report concrete approval or rejection reasons.
