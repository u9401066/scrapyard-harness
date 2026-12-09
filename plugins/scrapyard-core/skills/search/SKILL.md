---
name: search
description: Search tracked, non-sensitive worktree text for exact symbols and failure strings. Use before broad file reads.
license: Apache-2.0
compatibility: Requires a Scrapyard DSH search scope.
metadata:
  tool-group: search
  read-only: "true"
---

Use `search.literal` with a precise query and a small result limit. Search tracked source files only, then read the smallest relevant file. Sensitive and symlinked paths are excluded by policy.
