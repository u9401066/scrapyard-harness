---
name: code-hygiene
description: Fix or check modified files with deterministic formatter/linter adapters and anti-cheat guards. Use only when the patch hook needs explicit recovery or Verifier requests a hygiene audit.
license: Apache-2.0
compatibility: Supports Biome, ESLint/Prettier, Ruff, and rustfmt when installed in the target environment.
metadata:
  tool: code_hygiene
  unsafe-fixes: opt-in-only
---

Prefer `action: fix_modified`; unsafe semantic fixes remain disabled. If the tool reports introduced errors, fix those errors rather than adding suppression comments. Do not bypass verification flags or commit with `--no-verify`.
