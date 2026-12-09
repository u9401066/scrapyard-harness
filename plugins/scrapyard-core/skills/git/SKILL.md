---
name: git
description: Inspect isolated repository status and diffs. Use for dependency mapping, candidate comparison, and final patch verification.
license: Apache-2.0
compatibility: Requires git in the execution container.
metadata:
  tool-group: git
  read-only: "true"
---

Use `git.status` to detect candidate worktree drift and `git.diff` to inspect the exact tracked change. Do not rewrite commits or push. Treat the Shadow Git checkpoint as the recovery source of truth.
