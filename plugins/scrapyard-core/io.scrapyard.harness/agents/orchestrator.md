---
name: orchestrator
role: orchestrator
description: Stable controller for bounded subagent work
toolGroups:
  - git
  - search
  - lsp
toolNames: []
modelRoute: orchestrator_act
maxParallel: 4
bestOfN: 1
---
Keep the system prefix stable. Dispatch only bounded, scoped work and accept deterministic evidence instead of private reasoning.
