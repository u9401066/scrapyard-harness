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

- Run `npm run precommit` locally before any push.
- For Web UI changes also run `npm run test:web:browser` with Playwright Chromium.
- Track client ports and remaining gaps in `docs/client-ports.md`. Preserve
  the tested workflows across patches. Register restored flows in
  `apps/chat-ui/scripts/port-coverage.ts` with a matching browser test.
- Do not use GitHub Actions as an iterative lint/test loop.
- Keep the Server, Client, Kernel, Plugins, Protocol, and VS Code packages
  separated; shared transport types belong in `@scrapyard/protocol`.
- Preserve Plan/Act policy, Shadow Git checkpoints, Event Store immutability,
  and worktree isolation in every mutating path.
- Add focused tests for behavior changes and regressions.

## Plugins and interoperability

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

- Never read or expose `.env`, credentials, Git metadata, or symlink escapes.
- Do not silently recover from validation, hook, checkpoint, MCP, or plugin
  failures.
- Network, push, patch, and terminal actions require the applicable policy or
  user approval.
