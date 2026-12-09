# Active context

Current objective: keep Spec v0.3's control plane durable and deterministic while
the inference model remains replaceable.

Current implementation focus: server/client protocol parity, multi-agent
Best-of-N evidence, continuous lease recovery, and verified manifest evolution.

Do not allow model output to bypass Plan/Act, worktree isolation, hook checks,
or user approval.
