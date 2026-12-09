---
name: github-collaboration
description: Read GitHub issues and PR CI/review feedback, and open evidence-backed draft pull requests after explicit push approval.
license: Apache-2.0
compatibility: Requires the official GitHub CLI (`gh`) authenticated in the host environment and explicit push approval for mutations.
metadata:
  tools: github.issue_read,github.pr_checks,github.pr_create
  push-policy: approval-required
---

Use `github.issue_read` to ground PlanSpec in real issue requirements and `github.pr_checks` to inspect CI failures or review threads. Never attempt to push or open a PR with `github.pr_create` until explicit user push approval (`PR_PUSH_APPROVED`) has been recorded for the session.
