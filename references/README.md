# Public references and clean-room adaptation policy

The `web_client` entry in `upstreams.yaml` records the authorized Apache-2.0
Hugging Face Chat UI source in `apps/chat-ui`. Its license and change notices
travel with the app. The `mobile_ui` entry covers MIT-licensed Orca mobile
code and supporting utilities. See the [file-level provenance](../apps/chat-ui/src/lib/orca-mobile/README.md).
The following rules apply to the `references` entries.
Every runtime component under `packages/` is independently implemented in
TypeScript and licensed with this project under Apache-2.0.

## Reference-only rules

1. Record the public repository, relevant commit or release, and observed
   concept in `upstreams.yaml` when research is performed.
2. Implement the idea independently from this repository's own protocol,
   architecture, and tests.
3. Never copy upstream prompt text, source files, patches, generated output, or
   proprietary behavior.
4. Never represent compatibility with a project as redistributed source or
   upstream endorsement.
5. Use public documentation and publicly accessible repository behavior only.
6. Review Apache-2.0 obligations for this project and preserve third-party
   licenses for normal dependency packages.

## Current strategy

- Pi: independently implement the bounded microkernel loop.
- OpenCode/Codex: independently implement exploration and patch-first worktree
  behavior.
- Cline: independently implement Plan/Act, checkpoints, approvals, and Memory
  Bank semantics.
- Claude Code: use only public workflow concepts; no proprietary source claim.
- OpenClaw: independently implement event persistence, leases, and continuous
  recovery.
- Harness²: independently implement trace proposal and shadow replay.
- FrontierHarness Eval (`https://github.com/frontier-harness-eval/eval`):
  recorded as an external certification benchmark suite to evaluate Scrapyard
  Harness end-to-end without vendoring benchmark tasks or upstream source.

If a future dependency requires actual source distribution, it must become a
normal package dependency or a separately reviewed Apache-compatible module;
it must not silently enter this reference ledger.

Vibe Kanban informs task boards and checkpoint review. The VS Code approval
indicator uses Orca as an interaction reference. Source reuse is limited to
the mobile UI scope described above.
