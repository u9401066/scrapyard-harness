# Vendored references

Upstream coding-agent implementations are references, not the primary runtime.
This keeps the harness reviewable, TypeScript-first, and independent of upstream
release cadence.

## Allowed forms

1. **Pinned reference**: repository URL, license, commit SHA, purpose, and
   extracted invariants. Preferred for Cline, OpenCode, Codex, OpenClaw, Pi,
   Open WebUI, and other large systems.
2. **Narrow vendor**: one isolated primitive with its original license and an
   upstream commit/test fixture. Allowed only when an adapter cannot preserve the
   behavior cleanly.
3. **Compatibility adapter**: process, HTTP, MCP, JSON-RPC, or VS Code contracts
   implemented under `packages/`; no upstream source copy is required.

## Not allowed

- Importing an entire agent tree into this repository.
- Vendoring code whose license has not been reviewed and recorded.
- Mixing upstream prompt text, trademarks, or closed-source behavior with the
  project's own claims.
- Treating `Claude Code` or another proprietary implementation as redistributable
  source. Only public contracts and observable integration patterns may be used.

Every future entry in `vendor/` must record:

- upstream repository and exact commit;
- SPDX license;
- source paths and copied bytes;
- reason for vendoring instead of adapting;
- local modifications;
- deterministic verification command;
- explicit removal/review date.

This policy intentionally favors small, testable adapters over source-tree
convergence.
