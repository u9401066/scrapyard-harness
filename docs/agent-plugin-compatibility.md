# Agent Plugins compatibility

Scrapyard implements Agent Plugins **1.0.0**, the current published portable
release. Agent Plugins 1.1 hook schemas are observed as a working draft and are
not claimed as conformant runtime support.

## Portable package layout

```text
my-plugin/
├── plugin.json
├── skills/
│   └── my-skill/
│       └── SKILL.md
└── mcp.json                         # optional
```

`plugin.json` and `mcp.json` schemas are embedded as local Zod validation rules;
the loader never retrieves a schema during plugin activation. Unknown top-level
manifest fields are reported and ignored as required by v1.0. Invalid required
fields reject the plugin, while an invalid Skill or MCP server is skipped without
preventing independent components from loading.

## Scrapyard extension

DSH tools, prompts, agents, hooks, and LSP providers are client-owned and live
under the reverse-domain namespace:

```text
io.scrapyard.harness/
├── extension.json
├── agents/
├── prompts/
└── hooks/
```

`extension.json` validates:

- DSH tool names, groups, read-only state, roles, and implementation IDs;
- prompt and agent files contained under the extension root;
- VS Code native or stdio LSP providers;
- language/operation/priority routing.

It is not copied into `plugin.json` top-level fields.

## Agent Skills

Skills use progressive disclosure:

1. startup catalog: name, description, plugin/source, logical location;
2. explicit/model activation: body of the selected `SKILL.md`;
3. referenced scripts/resources: loaded only by that skill workflow.

The loader discovers:

- installed `plugins/<plugin>/skills/<skill>/SKILL.md`;
- project `.agents/skills/<skill>/SKILL.md`;
- `.scrapyard/skills/<skill>/SKILL.md`.

Project skills take precedence over installed plugin skills on name collision.

## MCP

`mcp.json` supports the v1.0 `stdio`, `streamable-http`, and `sse` closed
variants. Scrapyard executes:

- `stdio` with the official `@modelcontextprotocol/client` transport;
- `streamable-http` with the official handshake and same-origin redirect
  policy;
- legacy `sse` as explicitly unsupported/diagnosed until enabled.

Plugin stdio processes receive `PLUGIN_ROOT` and a persistent writable
`PLUGIN_DATA`; `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` expand only in the specified
runtime fields. Secrets do not belong in visible `env` or HTTP headers.

Scrapyard also exposes its own MCP endpoint at `/mcp`. Installed clients can
discover plugins/skills/task routes and invoke policy-gated session tools.

## DSH relationship

Agent Plugins standardizes packaging and discovery. DSH provides runtime
behavior:

- role and mode scoping;
- Tool Policy and approvals;
- session/worktree binding;
- Event Store and Task Route telemetry;
- LSP/MCP/code-search/terminal providers;
- rollback and checkpoint association.

An installed plugin can add portable Skills and MCP without touching core code.
An extension tool is enabled only when a DSH implementation with the same
name/group/read-only contract is registered.

## Conformance command

```sh
npm run precommit
```

Stage the plugin changes first. The hook selects the affected plugin
directories and validates their packages and project Agent Skills.
