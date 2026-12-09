---
name: git-workflow
description: Inspect Git history, blame, cumulative session branch diffs, and create hygiene-verified commits inside isolated Scrapyard worktrees.
license: Apache-2.0
compatibility: Requires Git in the server runtime environment.
metadata:
  tools: git.log,git.show,git.blame,git.branch_diff,git.commit
---

Use `git.log`, `git.show`, and `git.blame` to trace root causes before editing unfamiliar code. Use `git.branch_diff` with `statOnly: true` first on large sessions to keep context bounded. Never pass `--no-verify` or bypass hygiene checks when committing inside a session branch.
