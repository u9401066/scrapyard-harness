---
name: scrapyard-development
description: Develop Scrapyard Harness changes while preserving TypeScript, Agent Plugins 1.0, DSH isolation, precommit evidence, and Apache-2.0 reference-only policy.
license: Apache-2.0
compatibility: Requires Node.js 24 or Node.js 22.17+, npm 11, Git, and Docker for container validation.
metadata:
  project: scrapyard-harness
  workflow: precommit-before-push
---

Read the root `AGENTS.md`, then use the narrowest package and task route. Keep Agent Plugins portable data in `plugin.json`, `skills/`, and `mcp.json`; keep prompts, agents, hooks, LSP providers, and DSH implementation mapping under `io.scrapyard.harness/`.

Run `npm run precommit` before committing. Maintain the Apache-2.0 Hugging Face Chat UI derivative in `apps/chat-ui` per AGENTS.md and run `npm run test:web:browser` for UI changes. Keep selected Orca mobile UI and helper imports under MIT in `src/lib/orca-mobile` with provenance and license. Other public agent projects remain reference-only. Add a focused regression test for every plugin loader, scope, MCP transport, or UI contract change.
