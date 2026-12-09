# SPEC 04: LSP verify and semantic refactor

`scrapyard-lsp-verify` is an Agent Plugins 1.0 package. Its tools are:

- `lsp_check`: file, modified-files, or workspace diagnostics;
- `lsp_refactor`: rename symbol, organize imports, or apply one quick fix.

## Mode routing

### Remote Repo

- TS/JS: the server keeps a `ts.LanguageService` per worktree and incrementally
  refreshes changed script versions.
- Other languages: the configured Agent Plugin stdio LSP provider is used.

### VS Code local

`node.ide_query` and the future refactor RPC map to native VS Code commands so
the result follows the editor's current project state.

## Diagnostic diff

For a mutation:

```text
introduced = diagnostics(after) - diagnostics(before)
```

The key includes file, line, character, diagnostic code, and normalized message.
Unchanged pre-existing warnings are not returned to the coder. The result also
includes the source line for each new issue.

## Compiler-derived edits

Rename and quick-fix return `ts.FileTextChanges`, not model-generated line
patches. All edits are:

1. sorted from the end of each file;
2. converted to one unified diff;
3. applied through the checkpointed mutation transaction;
4. checked again for a new diagnostic delta.

This preserves imports and cross-file references while keeping the model-visible
schema small.
