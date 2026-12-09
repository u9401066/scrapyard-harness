# AGENTS.md

## Project

`scrapyard-harness` is an Apache-2.0, all-TypeScript monorepo for durable,
isolated coding-agent sessions. Public agent projects are reference material
only; do not copy upstream source, prompts, patches, or generated output.

## Required workflow

- Run `npm run precommit` locally before any push.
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
