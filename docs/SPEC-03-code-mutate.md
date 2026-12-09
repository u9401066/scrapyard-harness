# SPEC 03: Code mutation

`scrapyard-code-mutate` is an Agent Plugins 1.0 package with one portable Skill
and a Scrapyard DSH extension. It exposes two model tools:

- `apply_patch`: one-file create, fuzzy update, or protected delete;
- `ast_rewrite`: bounded multi-file AST replacements with dry-run preview.

Both tools are ACT/Coder-only.

## `apply_patch`

Unified diffs are accepted directly. The fuzzy form accepts either
`SEARCH/REPLACE` blocks or Codex-style hunk lines. The engine:

1. resolves the path inside the session worktree;
2. rejects missing/ambiguous hunks, escaped symlinks, and sensitive paths;
3. performs all matching in memory;
4. creates a standard unified diff;
5. calls the existing shadow-checkpoint/hook/formatter/rollback path;
6. snapshots LSP diagnostics before and after.

No partial hunk is written. A failed hunk leaves the worktree unchanged.

Delete operations query TypeScript references for every exported declaration.
Any external reference blocks the delete and is returned to the agent.

## `ast_rewrite`

`@ast-grep/napi` parses only files in the requested language/glob. A dry run
returns file/match counts and the generated diff. An applied rewrite combines
all file diffs into one patch transaction. Comments and string literals are not
matched as syntax nodes.

## Hooks

- Pre-tool: mode/policy, reference guard, Shadow Git checkpoint.
- Post-tool: existing project formatter and filesystem hooks.
- Post-tool verification: diagnostic delta only; pre-existing diagnostics are
  excluded from the new issue list.
- Failure: restore pre-tool checkpoint and append explicit tool-result evidence.

## Safety boundary

The model never receives a raw arbitrary-file writer. Even after an AST rewrite,
the final write is performed by the same Git patch/checkpoint path as a normal
patch.
