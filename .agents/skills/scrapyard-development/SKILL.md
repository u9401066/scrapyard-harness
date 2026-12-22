---
name: scrapyard-development
description: Develop Scrapyard Harness changes while preserving TypeScript, Agent Plugins 1.0, DSH isolation, precommit evidence, and Apache-2.0 reference-only policy.
license: Apache-2.0
metadata:
  compatibility: Requires Node.js 24 or Node.js 22.17+, npm 11, Git, and Docker for container validation.
  project: scrapyard-harness
  workflow: local-staged-precommit
---

Read the root `AGENTS.md`, then use the narrowest package and task route. Keep Agent Plugins portable data in `plugin.json`, `skills/`, and `mcp.json`; keep prompts, agents, hooks, LSP providers, and DSH implementation mapping under `io.scrapyard.harness/`.

For an upstream import, upgrade or workflow adaptation, inspect `npm run ports:check -- --list` and follow [the port checklist](../../../references/README.md). Update the pinned source, contract, retained capabilities, gaps and regression IDs together. Reproduce a gap before patching it and link its resolution to a tested capability. Report the remaining differences.

Keep agent message formatting in the internal `scrapyard-toon` plugin. Send typed artifacts to the codec once at the model boundary. Preserve native tool JSON, event payloads, approvals and repair checks. Test the actual model requests and verify decoded values.

Stage intended changes. Run `git hook run pre-commit` or `npm run precommit` locally. Keep the smoke tests and affected checks, including selected Chromium flows. Staged Svelte components and new releases also run the Web type check after incremental compilation. Keep the browser and type checks together when testing changes to Svelte state. Fix failures and report the actual scope. Use local checks for releases and important changes too. Run or rerun full CI only when explicitly requested by the user for the current change. Skip routine full suites, benchmarks and pre-push test loops.

Close each usable feature milestone or completed fix batch with the local release procedure in CONTRIBUTING.md. Update versions, check release notes, push main and an annotated tag, then publish the matching GitHub Release. Use minor for features and patch for fixes. Leave intermediate commits and documentation changes untagged. No timers or CI dependency.

Use `npm run release:prepare` once for all versioned bundles. Review the three READMEs, `.scrapyard/memory/` and `memory-bank/` with the release notes. Build the VSIX, run `npm run release:verify`, and attach that exact asset. On managed targets, back up durable state before switching services. Verify the running Server, bundled Client, Web pairing page, download digest and actual extension installation per CONTRIBUTING.md. Report any pending reload or unverified host. Never publish local connection details or raw run data.

Maintain the Apache-2.0 Hugging Face Chat UI derivative in `apps/chat-ui` per AGENTS.md. Keep selected Orca mobile UI and helper imports under MIT in `src/lib/orca-mobile` with provenance and license. Other public agent projects remain reference-only. Add a focused regression test for every plugin loader, scope, MCP transport, or UI contract change.

Test the independent Orca desktop plugin using the separate fork and synthetic data per docs/orca.md. Keep observer SDK, generated adapter assets and tested Desktop pins in sync. The fork has no additional source import rights in Harness.

Build and test the native ACP CLI separately from the read-only panel. Check terminal and Desktop against an isolated Harness, verify the plan gate and reloading, then pin the adapter release entry in the fork. Never put live model calls in hooks.

For the optional Orca Web renderer, follow [the paired browser journey](../../../docs/orca.md) with the pinned release and both notices. Keep the renderer outside Harness Git. Verify both surfaces preserve the same session, draft and approval boundaries. Run the offline contract cases in hooks and the published-byte journey when shipping the integration.

Use the local inference boundary in `docs/local-inference.md`. Keep Agent and DSH work off hosted agents, including experiments. Check the Linux network namespace prerequisite before tool tests. Preserve explicit denial on isolation failure.

For managed Gateway changes, follow [the supervision runbook](../../../docs/gateway.md). Inject faults only in disposable services. Check the idle state and backup before switching versions, then verify `gateway doctor` and existing grants. Report a running soak separately from a completed observation.
