# Contributing

This project is Apache-2.0 licensed.

## Before pushing

Run the complete local gate:

```sh
npm run precommit
```

It checks plugins, formatting, TypeScript and Svelte, builds the server, Web
app and VS Code bundle, runs the core and device tests, and audits dependencies.
For Web UI changes install Chromium with `npx playwright install chromium` once
and run `npm run test:web:browser` as well.
The full Chromium run checks the [client workflows](docs/client-ports.md)
against passing tests. For a port, record the upstream behavior, what the
adapter preserves and any remaining gap. Add a test for each restored flow
and register its stable ID in `apps/chat-ui/scripts/port-coverage.ts`.

Trigger or rerun CI only for a release/main merge or a genuinely unresolved
runner-specific issue. Avoid using Actions as an iterative lint/test loop.

## Source-origin rule

Do not copy upstream agent code, prompts, patches, or generated output into this
repository. Public repositories may be studied for concepts and observable
interfaces, then reimplemented independently in this TypeScript workspace.
Record references under `references/`.

One exception is Hugging Face Chat UI in `apps/chat-ui`. Maintain it in
this repository, preserve its Apache-2.0 LICENSE and attribution, identify
modified files, and update the recorded revision on upstream imports.
Use the root npm workspace and shared client exports. The second exception
covers selected MIT-licensed Orca mobile components and their supporting
utilities in `apps/chat-ui/src/lib/orca-mobile`. Preserve the license, credit
Lovecast, document source paths and revisions, and test mobile interactions.
Other Orca subsystems and Vibe Kanban remain workflow references.
