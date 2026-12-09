---
name: shell
description: Run repository-declared deterministic verification hooks in an isolated coder or verifier worktree.
license: Apache-2.0
compatibility: Requires a candidate worktree and a checked-in harness manifest.
metadata:
  tool-group: shell
  read-only: "false"
---

Use `shell.verify` only for the repository's `on_stop` hook. Do not invent shell commands or bypass the PreToolUse policy. A failed verification invalidates the candidate; restore the pre-tool checkpoint and report the concrete error.
