# SPEC 05: Code hygiene

`scrapyard-code-hygiene` is a DSH extension plugin whose normal operation is a
zero-context hook pipeline, not a model workflow.

## Hook stages

1. `preToolUse(apply_patch)` captures the current linter diagnostic set.
2. `postToolUse(apply_patch)` detects the target toolchain, runs safe autofixes,
   checks again, and keeps only newly introduced residual errors.
3. `onStop` runs a final check-only gate and scans added lines for suppression
   comments.

The hook returns a one-line success fact when clean. Raw machine diagnostics are
stored in the tool result; the model sees at most five new errors.

## Adapter selection

Selection is deterministic and never installs packages over the network:

1. Biome for TS/JS when a local or harness binary and project config exist;
2. local ESLint then Prettier;
3. Ruff for Python;
4. rustfmt for Rust.

Commands use structured argv, `shell: false`, and a 3-second timeout. Unsafe
fixes are disabled unless the explicit tool call opts in.

## Anti-cheat

The plugin blocks newly added:

- `@ts-ignore` / `@ts-nocheck`;
- `eslint-disable` variants;
- `biome-ignore`;
- `# noqa`;
- `# type: ignore`.

The Smart Terminal policy blocks `git commit --no-verify` / `-n`.

## Manual tool

`code_hygiene` supports:

- `fix_modified`;
- `check_only`;
- optional path scope;
- `includeUnsafeFixes`, default `false`.

Manual use is limited to Coder/Verifier. Normal patches are already processed
by the hook.
