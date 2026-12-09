---
name: smart-terminal
description: Run finite commands or manage persistent PTY sessions with structured argv, deterministic output, timeout, and policy enforcement. Use before guessing that a build or server completed.
license: Apache-2.0
compatibility: Requires the Scrapyard shell tool group and ACT mode.
metadata:
  tools: "terminal.exec,terminal.session"
  mode: ACT-only
  shell-default: "false"
---

Use `terminal.exec` for tests, builds, linters, and other commands that must terminate. Provide `command` and separate `args`; do not encode a shell pipeline. Use `terminal.session` only for a watcher, REPL, or long-lived server. After input, call `wait_for` with a concrete ready marker or rely on screen-settle behavior. Read a snapshot before sending another key sequence, and kill the session when it is no longer needed.
