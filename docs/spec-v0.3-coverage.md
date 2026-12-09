# Spec v0.3 coverage

This table distinguishes implemented mechanisms from compatibility references.

| Spec capability                  | Implemented mechanism                                                                                         | Boundary                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Brain / server / UI separation   | `server` owns state and scheduling; `client` is stateless; `vscode-client` is a node adapter                  | Open WebUI remains externally hosted                                                                             |
| Stable prefix / isolated context | `MicroKernel` uses a fixed role prefix and independent run history; summaries/artifacts cross boundaries      | KV cache hit rate is telemetry, not inferred                                                                     |
| DSH modularity                   | `PluginBus` scopes filesystem, git, shell, LSP, MCP, and search by role/run                                   | Plugins must register typed tools                                                                                |
| Pi microkernel                   | `packages/kernel` bounded tool/final loop                                                                     | <300 LoC; model behavior stays in `AgentModel`                                                                   |
| OpenCode exploration             | Explorer Markdown definition + up to four read-only independent runs                                          | Pattern compatibility, not an upstream binary copy                                                               |
| Codex coding                     | Coder returns patch, applies it in a candidate worktree, runs hooks, and emits diff evidence                  | OpenAI-compatible local model; not the proprietary Codex service                                                 |
| Cline checkpoints / Plan-Act     | Worktree checkpoints, guarded ACT, resume, steering, hook events, Memory Bank templates                       | Restore affects one isolated worktree                                                                            |
| Claude Code multi-agent          | Shared task table, role runs, scoped tools, subagent artifacts, deterministic verifier                        | No hidden chain-of-thought exchange                                                                              |
| OpenClaw persistence             | SQLite WAL, leases, heartbeats, continuous runner, stale-run task requeue                                     | 24-hour durability is lease/event based, not RAM based                                                           |
| Open WebUI                       | OpenAI models/chat endpoints, `chat_id`, SSE details, slash commands                                          | UI is an external client                                                                                         |
| VS Code                          | WebSocket JSON-RPC, native LSP, native `vscode.diff`, steering/approval, local patch and command confirmation | It cannot bypass VS Code user approval                                                                           |
| Mode A RemoteRepo                | Registered Git repository → isolated session worktree                                                         | Current server backend                                                                                           |
| Mode B VS Code node              | Server-to-client `node.ide_query`, `node.apply_patch`, and `node.exec_sandbox` capabilities                   | Local node must be attached and approve mutations                                                                |
| MCP Hub                          | Environment-configured server map, per-server tool allowlist, JSON-RPC `tools/call`                           | Network calls are unavailable to roles without MCP scope                                                         |
| Harness²                         | Trace metrics → proposal → shadow replay → `verified` → explicit apply                                        | Never pushes Git or auto-applies a failed proposal                                                               |
| Benchmarks                       | Unit/integration, lease recovery, worktree isolation, RPC, replay, and Docker smoke tests are supported       | Aider/SWE-bench/Terminal-Bench datasets are not bundled; they require external licensed assets and model runtime |

## Safe autonomy

The continuous runner may claim tasks, recover expired runs, generate evolution
proposals, and shadow-replay them. It **cannot**:

- push or commit to a remote repository;
- apply an unverified Harness² proposal;
- use an MCP tool absent from the server allowlist;
- execute local VS Code commands without user confirmation;
- bypass Plan/Act policy with model output.

## Reference/adaptation estimate

| Scope                                            | Expected effort | Repository effect                            |
| ------------------------------------------------ | --------------- | -------------------------------------------- |
| Public reference ledger + notes                  | <1 day          | no upstream source or runtime dependency     |
| One independently implemented adapter with tests | 2–5 days        | TypeScript package only                      |
| MCP/process adapter for one upstream agent       | 3–7 days        | `packages/server` adapter only               |
| Full OpenCode/Cline/OpenClaw source integration  | 4–8+ weeks      | large maintenance/licensing/security surface |

The v0.3 path is public concept reference plus independent TypeScript
implementation, not source copying. See [reference policy](../references/README.md).
