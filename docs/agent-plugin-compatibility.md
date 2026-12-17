# Agent Plugins compatibility

Scrapyard targets [Agent Plugins 1.0.0](https://github.com/agentplugins/agent-plugins-spec/blob/main/spec/1.0.0.md).
Upstream has published [1.1.0](https://github.com/agentplugins/agent-plugins-spec/blob/main/spec/1.1.0.md).
The loader recognizes the 1.0.0 schema IDs. Harness worktree hooks are separate
from the 1.1.0 portable hook format. See the [plugin inventory, design principles
and open issues](agent-plugin-audit.md) for measured coverage and planned work.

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
└── prompts/
```

`extension.json` validates:

- DSH tool names, groups, read-only state, roles, and implementation IDs;
- prompt and agent files contained under the extension root;
- VS Code native or stdio LSP providers;
- language/operation/priority routing.

It is not copied into `plugin.json` top-level fields.

## Internal agent messages

The [scrapyard-toon extension](../plugins/scrapyard-toon/io.scrapyard.harness/extension.json)
declares the internal `messageCodec`. Harness loads the bundled plugin even
when the configured plugin paths only contain other providers. Its
[TypeScript implementation](../packages/server/src/plugins/agent-messages.ts)
uses the [official SDK](https://github.com/toon-format/toon). The loader
checks the provider name, format and observation limit. A malformed codec
declaration prevents activation. No plugin script runs to format a message.

The scheduler and both default and routed models share a codec instance.
The server applies it automatically without an extra model turn. The
`toon` skill explains the notation when requested. The plugin grants no
tool permissions and starts no MCP server.

| Message                                                                                              | Representation                                           |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Subagent tasks, Explorer findings, repair briefs, skill metadata, structural diffs and goal evidence | TOON in the model's task message                         |
| Compacted working state                                                                              | A separate TOON message retaining the stable task prefix |
| Tool observations                                                                                    | TOON with success status, output and any error           |
| Kernel values, stored events, original human turns and steering                                      | Existing typed objects or text                           |
| Provider envelopes, tool call arguments, PlanSpec and verifier replies                               | Existing JSON contracts and validation                   |

The default observation limit is 8,000 UTF-16 code units. The supported
range is 512–8,000. Longer results carry `truncated`, `omittedChars`,
`head` and `tail` in a valid TOON document. Compaction counts the text
actually sent. The provider's usage report still governs token accounting.
TOON works best with repeated columns. Deep or irregular objects can
consume more tokens than compact JSON.

The [handoff tests](../packages/server/tests/agent-messages.test.ts) exercise
the real scheduler with simulated model replies. They check decoded values,
worktree isolation and the original plugin catalog contract. Run
`npm run precommit` after staging a codec change to include replay and
compaction checks.

## Agent Skills

Skills use progressive disclosure in the model context. During discovery the
loader currently reads the whole file to parse its frontmatter. The following
steps describe what becomes visible to the model.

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
DSH implementations are registered by the server. The startup check reports
missing names and mismatched groups, read-only flags or implementation IDs.
It does not check the reverse mapping or role parity. Runtime tool access
depends on the selected agent, task route, scoped bus and tool policy.

Starting with v0.12.2, declare every required tool in the agent's `toolNames`.
An omitted list defaults to an empty array. Both task scheduling and subgoal
verification pass an empty selection through to PluginBus, which grants no
tools. A direct bus caller that omits the scope's `toolNames` still receives
the tools allowed by its groups and role. The agent layer always supplies
the selected list.

## Conformance command

```sh
npm run plugins:validate
npm run precommit
```

The first command validates all bundled packages and project Skills. Stage the
intended changes before the second command to run scoped checks. Use the
[reproducible audit](agent-plugin-audit.md#如何重做盤點) for the registration
and role comparison. These local checks do not certify full conformance.
