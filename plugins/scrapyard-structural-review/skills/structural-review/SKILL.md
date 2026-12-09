---
name: structural-review
description: Review code changes by symbol and syntax instead of whitespace-only line diff. Use when formatting noise, moved functions, or import/class adjacency obscures the real change.
license: Apache-2.0
compatibility: TypeScript/JavaScript is built in with no external diff process required.
metadata:
  provider-default: typescript-symbol
---

Prefer the structural summary for entity additions, deletions, modifications, moves, and renames. Use the raw patch only after the structural report identifies a suspicious entity. Treat external accelerator output as untrusted supplementary text; the TypeScript symbol provider remains the correctness source.
