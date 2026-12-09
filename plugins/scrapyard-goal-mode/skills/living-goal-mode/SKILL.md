---
name: living-goal-mode
description: Manage multiple living sub-goals, revise stale assumptions safely during execution, and verify each sub-goal with dedicated specialist verifier agents.
---

# Living Goal Mode

Use this skill when a session has multiple concurrent or evolving objectives.

## Workflow
1. Call `goals.inspect` to read active, verified, and blocked sub-goals (never assume the initial prompt is still complete).
2. When new repository facts invalidate an assumption or reveal a missing prerequisite, call `goals.propose_revision` with a concise rationale:
   - Refining acceptance criteria or adding a prerequisite sub-goal applies immediately with an immutable `GOAL_REVISED` audit trail.
   - Superseding or dropping a user-authored goal pauses for remote user approval via `approval.request`.
3. Verify each completed sub-goal with `goals.verify_subgoal` so its assigned specialist verifier (`test-verifier`, `security-verifier`, or `verifier`) checks only its scoped acceptance criteria.
4. If verification fails because the sub-goal itself is obsolete, return `staleGoal: true` with `suggestedRevision` instead of looping blindly.
