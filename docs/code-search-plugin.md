# Graph-guided code search plugin

`scrapyard-code-search` is an Agent Plugins 1.0 package. Its portable contents
are `plugin.json`, `skills/code-search/SKILL.md`, and the
`io.scrapyard.harness` client extension. It is independently implemented in
TypeScript and does not copy upstream LocAgent/RepoGraph/Agentless source.

## Stable DSH tools

| Tool                      | Purpose                                                                                        |
| ------------------------- | ---------------------------------------------------------------------------------------------- |
| `code_search.repo_map`    | Token-bounded exported class/function/interface/type map                                       |
| `code_search.search`      | `text`, `ast`, `hybrid`, or `cochange` mode                                                    |
| `code_search.symbol_nav`  | TS LanguageService or LSP definition/references/hover/diagnostics plus bounded graph traversal |
| `code_search.read_symbol` | Exact AST block or line range with nearby context                                              |

These four names stay fixed to stabilize model tool calling and KV-cache
prefixes. New algorithms become modes or provider implementations rather than
new model tools.

## Search funnel

1. `repo_map` selects likely subsystem files.
2. `search` locates an exact symbol, syntax pattern, semantic file, or temporal
   co-change relationship.
3. `symbol_nav` follows `contains`, `imports`, `invokes`, or `inherits` edges for
   at most four hops.
4. `read_symbol` returns one bounded AST block.

Ripgrep output is parsed as JSON. If its selected output would exceed 4,000
characters, the tool returns directory-level hit counts instead of partial
low-information matches. ast-grep enriches text hits with the closest
function/method/class signature when the target is TS/JS.

## Remote/Local routing

- TS/JS in Remote Repo mode uses an in-memory TypeScript `LanguageService`.
- Non-TS operations route through the LSP Provider Registry.
- VS Code Mode B registers a high-priority `vscode-node` provider over reverse
  JSON-RPC.
- Additional Agent Plugins may declare `stdio` LSP providers under
  `io.scrapyard.harness/lspProviders`.

## Graph model

The repository graph stores:

- nodes: file, class, method, function, interface;
- edges: contains, imports, invokes, inherits.

Traversal output is an indented tree, which is intentionally lower-token than
an edge JSON list. The cache has a 30-second TTL and is invalidated across
worktrees naturally by keying on the session worktree path.

## Boundaries

- `@ast-grep/napi` currently covers TypeScript, TSX, JavaScript, and JSX.
- Other languages retain ripgrep and headless LSP/VS Code routing.
- Runtime trace/V8 coverage is a future PostToolUse provider, not a replacement
  for deterministic static localization.
- Joern/CPG analysis is out of the default hot path because of its build cost.
