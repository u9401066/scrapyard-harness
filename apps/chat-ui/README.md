# Scrapyard Web

This workspace adapts [Hugging Face Chat UI](https://github.com/huggingface/chat-ui)
for Harness. It shares the root lockfile, `@scrapyard/protocol` contracts and
`@scrapyard/client` presentation exports. The Web app runs as a separate
process from Harness. One checkout contains both.

## Run

From the repository root, run `npm ci`, then follow the
[server instructions](../../README.md#hugging-face-chat-ui-workspace).
Use `npm run dev:web` for development or `npm run build:web` followed by
`npm run start:web` for the production build. Open
[the workspace](http://127.0.0.1:3080/workspaces) and approve the browser's
pairing code in VS Code or with the Harness CLI.

The Web server proxies requests to `SCRAPYARD_URL`, which defaults to
`http://127.0.0.1:8080`. Harness owns the model configuration, SQLite
database, device grants and session history. The browser receives an HttpOnly
device cookie. Keep the API on a trusted interface.

The production listener defaults to `HOST=127.0.0.1` and `PORT=3080`.
For a LAN listener, set both `SCRAPYARD_TLS_CERT` and `SCRAPYARD_TLS_KEY`
to certificate and key file paths. Set `ORIGIN` to the browser-facing URL
and advertise it with `SCRAPYARD_WEB_URL` on Harness.

## Maintain

On phones the project tabs move to the bottom. The More drawer links to
execution controls, agent history, diagnostics and conversation switching.
The changes view includes a searchable checkpoint file tree. See
[Orca mobile provenance](src/lib/orca-mobile/README.md) for the MIT components,
the Svelte port and the source update procedure.

The entry points in `src/scrapyard/routes` use the shared chat layout and
workspace adapter in `src/lib/components`. Preserve the [license](LICENSE)
and [change notices](NOTICE.scrapyard) on updates. Record each upstream
revision in the [reference ledger](../../references/upstreams.yaml).

Run `npm run precommit` at the root. Install the test browser once with
`npx playwright install chromium`, then run `npm run test:web:browser` for
composer, code block, diagnostic subscription, bottom navigation, keyboard,
drawer motion, file picker and cross-file review tests. The full run also
checks [required workflows](../../docs/client-ports.md) against the passing
test results. Run an individual test with `npx vitest run -t 'chat.drafts'`
from this directory during development.
