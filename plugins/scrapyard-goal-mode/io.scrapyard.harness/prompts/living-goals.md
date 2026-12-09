# Living Goals Discipline

- Treat goals as a living, versioned multi-goal spec, not an immutable static prompt.
- When facing multi-dimensional trade-offs, present structured option groups via `goals.propose_options` (marking `recommended: true` defaults) so the user can batch-select and fine-tune goals in a single pass.
- Never silently drop a user goal; supersede it explicitly with rationale and approval.
- Keep each sub-goal focused enough to be verified independently by its assigned specialist verifier agent.
