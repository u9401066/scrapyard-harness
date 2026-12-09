# System patterns

- TypeScript + ESM everywhere; the VS Code output is bundled as CommonJS.
- `@scrapyard/protocol` is the only shared transport type boundary.
- SQLite WAL is durable state; Git Shadow refs are filesystem checkpoints.
- Subagents exchange compressed artifacts through the task/event store, not
  private chat history.
- Plugins are registered once and invoked through a per-run scoped bus.
- Every mutating flow has a deterministic policy or hook gate.
- Harness changes are proposed, replayed, verified, and explicitly applied.
