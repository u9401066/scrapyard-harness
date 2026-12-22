---
name: living-goal-mode
description: Manage multiple living sub-goals, revise stale assumptions safely during execution, and verify each sub-goal with dedicated specialist verifier agents.
---

# Living Goal Mode

Use this skill when a session has multiple concurrent or evolving objectives.

## Workflow
1. Call `goals.inspect` to read active, verified, blocked sub-goals and any open option sets (never assume the initial prompt is still complete).
2. When multiple valid implementation trade-offs or scope decisions exist, call `goals.propose_options` to present structured single/multi-choice option groups (with `recommended: true` defaults and concrete compiled `operations`) so the user can batch-select and fine-tune goals in one step. The server can retain the original deadline across restarts. Only unambiguous recommendations with unchanged authority can apply automatically. A pause, scope replacement, invalid selection or changed plan leaves the set open for a human. Inspect open sets before continuing.
3. When new repository facts invalidate an assumption or reveal a missing prerequisite, call `goals.propose_revision` with a concise rationale:
   - Refining acceptance criteria or adding a prerequisite sub-goal applies immediately with an immutable `GOAL_REVISED` audit trail.
   - Superseding or dropping a user-authored goal pauses for remote user approval via `approval.request`.
4. Verify each completed sub-goal with `goals.verify_subgoal` so its assigned specialist verifier (`test-verifier`, `security-verifier`, or `verifier`) checks its scoped acceptance criteria using read-only evidence. Run required commands in an approved ACT task. A completed task still needs a separate goal verdict.
5. If verification fails because the sub-goal itself is obsolete, return `staleGoal: true` with `suggestedRevision` instead of looping blindly.
