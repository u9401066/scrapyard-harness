---
name: filesystem
description: Read bounded source files safely inside the session worktree. Use when an isolated agent needs exact file content without shell access.
license: Apache-2.0
compatibility: Requires a Scrapyard session worktree and filesystem tool scope.
metadata:
  tool-group: filesystem
  read-only: "true"
---

Use `filesystem.read_file` for one bounded UTF-8 file at a time. Prefer tracked files and narrow ranges from summaries before loading full content. Never request `.env`, credentials, Git metadata, or paths that escape the worktree.
