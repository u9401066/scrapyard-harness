# Structural review providers

`scrapyard-structural-review` is an Agent Plugin, because review algorithms are
expected to evolve independently from the DSH runtime and model schema.

## Default provider

The Apache-2.0 TypeScript provider parses TS/JS with `typescript`, compares symbol
kind/name/signature/body, and classifies:

- added;
- deleted;
- modified;
- moved;
- renamed;
- formatting-only.

Its report is the correctness baseline fed to the Verifier. It contains compact
entity descriptions rather than line-diff noise.

## Structural merge policy

GPL/LGPL merge tools are intentionally excluded from the dependency and
reference set. The Apache-2.0 implementation must solve parallel edits through
the `scrapyard-structural-review` TypeScript provider and Git's standard
three-way merge. Only disjoint entity edits are auto-merged; genuine same-entity
semantic conflicts remain explicit verifier tasks.

This keeps optional accelerators and the core distribution within MIT/Apache-2.0
boundaries.
