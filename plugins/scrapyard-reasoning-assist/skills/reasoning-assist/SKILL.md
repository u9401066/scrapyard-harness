---
name: reasoning-assist
description: Use structured hypothesis checkpoints and pre-action critique during complex debugging or architectural changes to prevent circular thinking in small/local reasoning models.
---

# Reasoning Assist

Use this skill when a coding task involves tricky root-cause analysis, multi-file invariants, or repeated test failures.

## Workflow
1. Before applying a non-trivial fix, call `reasoning.checkpoint` to commit your current hypothesis, concrete evidence, explicit assumptions, and the single next verification check.
2. If a prior fix attempt failed or touches sensitive/architectural paths, call `reasoning.critique` to run the deterministic + optional sentinel review before editing files.
3. Keep inner reasoning concise and grounded in observed tool outputs; avoid repeating the same hypothesis without gathering new evidence.
