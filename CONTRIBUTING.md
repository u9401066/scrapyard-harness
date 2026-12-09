# Contributing

This project is Apache-2.0 licensed.

## Before pushing

Run the complete local gate:

```sh
npm run precommit
```

It runs Biome, strict TypeScript checks, all Vitest suites, the VS Code bundle
build, and the dependency audit. Fix failures locally before requesting GitHub
Actions.

Trigger or rerun CI only for a release/main merge or a genuinely unresolved
runner-specific issue. Avoid using Actions as an iterative lint/test loop.

## Source-origin rule

Do not copy upstream agent code, prompts, patches, or generated output into this
repository. Public repositories may be studied for concepts and observable
interfaces, then reimplemented independently in this TypeScript workspace.
Record references under `references/`.
