# AGENTS.md

## Project

`scrapyard-harness` is an Apache-2.0, all-TypeScript monorepo for durable,
isolated coding-agent sessions. Maintain the primary web client directly in
`apps/chat-ui` on the same branch as Harness. Importing, building, modifying
and distributing the relevant parts of Hugging Face Chat UI
(https://github.com/huggingface/chat-ui) in this workspace is authorized.
Keep the UI under Apache-2.0, retain upstream attribution and license notices,
identify modified files, and record the upstream revision in `NOTICE.scrapyard`
and `references/upstreams.yaml`. Respect individual dependency and asset
licenses. Selected MIT-licensed Orca mobile UI and its supporting TypeScript
utilities may be imported and adapted in `apps/chat-ui/src/lib/orca-mobile`.
Keep the Lovecast copyright, full MIT license, upstream paths and revisions
with these files. Also update the app notices and reference ledger. Keep the
Harness API, device pairing and approval policies in charge of execution.
Other Orca code, Vibe Kanban and other public agent projects remain reference
material only. Do not copy their source, prompts, patches or generated output.

## Learn from failures

Scrapyard 可以容許開發中的失敗，但每一次失敗都應該留下足以避免下次重犯的證據。

- Record the failing revision, minimal input, expected outcome and observed
  result. Keep the original failed attempt when retries succeed. Reduce
  reproducible defects to offline regression tests before closing the fix.
- Keep pre-commit evidence under ignored `data/failures/`. Preserve kernel
  failure events in the original run. Never publish raw prompts, tool input,
  endpoint details, credentials, private code or exception text as evidence.
- For model comparisons, use paired synthetic fixtures, separate exact edits
  from completed runs, and report errors, regressions, latency and token cost.
  See `docs/failure-evidence.md`. Use an approved endpoint for live comparisons.
  Ordinary hooks use offline fixtures.

## Preserve capabilities across ports

For every open-source component, dependency integration or independently
adapted workflow, keep five records together in `references/upstreams.yaml`.

1. Pin the source revision or package version, license, reuse policy and scope.
2. Define inputs, outputs, roles and permissions, including denial boundaries.
3. List the upstream behaviors in scope and what users can do locally.
4. Record omissions and differences with concrete acceptance criteria.
5. Link each retained capability to runnable regression IDs. Keep those IDs
   stable across patches. Close a gap with `closed_by` and tested behavior.

Read `references/README.md` for the schema. Use `npm run ports:check -- --list`
to inspect coverage. Compare upgrades against the actual upstream manually.
The hook checks registered evidence and runs affected cases. A ledger change
or release runs every protected case. Recording a source grants no new rights.

## Clients and connections

- Keep one Harness conversation ID for the Web chat, the VS Code chat and the
  coding session. A conversation can acquire a repository after it starts.
  The server owns execution and the event history when all clients disconnect.
- Use GitHub Copilot Chat as the interaction reference for the IDE session
  list, conversation, composer and task progress. Use stable VS Code views,
  commands and diff editors. The Scrapyard extension connects to Harness over
  WebSocket. The Web workspace uses Harness events over SSE.
- Pair a browser once per profile and Harness installation. Keep the scoped,
  revocable device grant in SQLite as a hash and the device credential in an
  HttpOnly cookie. Reopening either client, switching projects or restarting
  services must preserve a valid authorization. Keep the no-token pairing
  path available for local development.
- Remember IDE connection credentials in VS Code SecretStorage for the chosen
  server. Connection approval and Plan/Act or local tool approvals are separate.

- Maintain shared conversation labels, workflow states, semantic colors and code
  captions in `packages/client`. Both clients consume the package exports
  `@scrapyard/client/presentation` and `@scrapyard/client/presentation.css`.
  Keep a single source for these files and one root npm lockfile.
- Keep human turns in the transcript. Show decisions and blocked or terminal
  outcomes next to it. Diagnostics are opt-in. A background event must preserve
  the current draft, focus, scroll position and expanded code blocks.
- In `apps/chat-ui`, route both conversation entry points through `ChatLayout` and
  upstream `ChatWindow`. Connect the Harness transcript and project controls
  through its workspace adapter. Preserve upstream navigation, the composer,
  the Markdown renderer and code tools. Inspect Microsoft's current VS Code
  workbench and Copilot extension for interaction patterns. Keep IDE
  integration on stable extension APIs.

## Required workflow

- Use Traditional Chinese for progress and verification reports. Replace
  obsolete APIs directly during early development. Update callers, tests,
  contracts and docs together. Preserve immutable historical evidence.
- Set `git config core.hooksPath .githooks` once. Stage the intended changes.
  Run `npm run precommit` locally before pushing. Both `git hook run pre-commit`
  and a normal commit invoke it. Code changes run core smoke tests plus
  affected checks. A staged Svelte component or release also runs the Web
  Svelte type check after compilation. Include staged YAML ledgers and workflows in the Biome
  check. Fix failures and rerun the hook. Report the actual scope.
- During supervised self-improvement, create a fresh session branch. Review
  the actual diff and regression before a maintainer cherry-picks a specific
  commit with provenance. Never force a review branch. Prepare dependencies
  before fast ACT commits. Socket fixtures use a nested private loopback
  inside an isolated Git hook. Keep terminal isolation and fail on setup errors.
- Use local precommit and the selected smoke and regression checks for
  development and releases. Run or rerun full CI only when the user explicitly
  requests it for the current change. This also applies to migrations, trust
  boundaries, breaking contracts and broad upgrades. Never trigger Actions
  automatically on push, PR, tag, release or schedule. Skip routine full
  suites, benchmarks, repository-wide checks and pre-push test loops.
- At a usable feature milestone or completed fix batch, update main, publish
  an annotated version tag and create a GitHub Release from the local checkout
  per CONTRIBUTING.md. Bump minor for features and patch for fixes. Group related
  commits. Skip unfinished work and documentation-only edits. No timer, polling
  or CI dependency. Never overwrite a published tag.
- A release includes the Server, shared Client, Protocol, Web build and VSIX
  from one revision. Use `release:prepare` once, then `package:vsix` and
  `release:verify`. Attach the verified VSIX to the Release. Compare its
  digest with the Web download and check the running server and the actual
  installed extension on every managed target. Distinguish installed from
  activated. Keep device grants and existing approvals intact.
- Update the root, Web and extension READMEs, `.scrapyard/memory/` and
  `memory-bank/` at handoff. Keep release blocks generated. Record decisions,
  limitations and follow-ups separately from completed work. Update these
  instructions and CONTRIBUTING.md whenever the delivery process changes.
  Keep host-specific details, private memory, credentials and logs out of Git.
- Check stable dependency versions and the workspace lockfile when upgrading.
  Do not skip dependency resolution or force incompatible versions.
- Track client ports and remaining gaps in `docs/client-ports.md`. Preserve
  the tested workflows across patches. Register restored flows in
  `apps/chat-ui/scripts/port-coverage.ts` and `scripts/staged.mts` with a matching browser test.
- Keep the Server, Client, Kernel, Plugins, Protocol, and VS Code packages
  separated; shared transport types belong in `@scrapyard/protocol`.
- Preserve Plan/Act policy, Shadow Git checkpoints, Event Store immutability,
  and worktree isolation in every mutating path.
- Add focused tests for behavior changes and regressions.
- For this repository, candidate hooks check hygiene, diagnostic deltas,
  whitespace and edited JS/TS syntax without downloading dependencies or
  starting full suites. Preserve the staged pre-commit checks before integration.

## Plugins and interoperability

- Use the internal `scrapyard-toon` Agent Plugin and the official
  `@toon-format/toon` SDK for structured subagent handoffs, repair evidence,
  working-state projections and tool observations. Share one codec between
  the scheduler and all model routes. Keep typed kernel data, event history,
  approval decisions, external protocols and native tool arguments intact.
  Test round trips, truncation and cache stability when changing formats.
- Every installable plugin package MUST follow Agent Plugins Specification
  v1.0.0: root `plugin.json`, immediate `skills/<name>/SKILL.md`, and optional
  root `mcp.json`.
- Client-specific prompts, agents, hooks, LSP providers, and tool mapping belong
  only under `io.scrapyard.harness/`.
- A plugin MUST NOT put `hooks`, `agents`, `commands`, or `mcpServers` at the
  top level of `plugin.json`.
- Agent Skills use progressive disclosure. Load only name/description during
  catalog creation; load `SKILL.md` body after activation.
- MCP integrations must use the official SDK lifecycle and declared transport.
- LSP is a DSH capability plugin with stable `lsp.call` routing to VS Code
  native or installable remote providers.
- Use the fixed coding tool allowlist: search → structured mutation → terminal
  → hygiene/LSP verify. Do not add ad-hoc model-facing commands.
- A patch must pass hygiene and diagnostic-delta gates; do not bypass checks or
  add suppression comments.

## Safety

- Keep inference on approved loopback or private model services. Never relay
  work to hosted agents through DSH, MCP, plugins, clients, or evaluation CLIs.
  Use the local transport, isolate tool networking and fail closed. Keep the
  offline privacy regressions in `docs/local-inference.md` current.

- Never read or expose `.env`, credentials, Git metadata, or symlink escapes.
- Do not silently recover from validation, hook, checkpoint, MCP, or plugin
  failures.
- Network, push, patch, and terminal actions require the applicable policy or
  user approval.

Maintain the MIT Orca fork in u9401066/orca separately from this checkout. The independent u9401066/scrapyard-orca-adapter desktop plugin consumes the observer SDK. Keep the fork, plugin and Harness release pins separate. Do not import additional Orca source here. Test desktop pairing on synthetic data, preserve read-only device scope and verify that external links contain no credential.

Keep native Orca chat on the separate ACP CLI and CHAT grant. A host must pin the repository. Verify denial before approval, same-workspace reload, cancellation and revocation. Keep live model tests opt-in and synthetic.

## Independent Orca Web release

Keep the desktop fork, ACP adapter and browser renderer in separate release scopes.
The optional MIT renderer runs as trusted same-origin code. Verify its release
revision, module and both notices before installing outside this checkout.
Keep the deployment-only files out of Harness Git. Preserve the paired ChatLayout
and ChatWindow and the lightweight /workspaces fallback. For a renderer change
run the two-profile synthetic journey in docs/orca.md against the published bytes.
Keep arbitrary terminal commands and PTY operations outside Web grants.

## Gateway supervision

For an installed gateway upgrade, run the candidate gateway preflight under the target service settings while the incumbent is still running. A failed preflight leaves the incumbent untouched. Keep heartbeat incidents and minute samples distinct.

Run failure injection only against disposable databases, worktrees and service units. Preserve manual pauses and approval gates across shutdown. Verify an idle deployment and a SQLite backup before switching managed services. Check `gateway doctor` and dependent listeners after the switch. Report elapsed soak time, gaps and failures separately from offline checks.
