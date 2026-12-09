# Smart Terminal as a DSH extension plugin

## Layer split

The portable Agent Plugins package is intentionally small:

```text
plugin.json
skills/terminal/SKILL.md
io.scrapyard.harness/
  extension.json
  prompts/
```

Agent Plugins v1.0 owns package discovery, Skills, and MCP. Terminal lifecycle
is client-specific, so the DSH runtime declaration lives in the
`io.scrapyard.harness` extension. This preserves portability without
misrepresenting `term_exec` or PTY sessions as portable MCP tools.

DSH remains the stable execution contract:

```text
PluginBus
  -> scoped policy
  -> Task/agent/worktree identity
  -> terminal tool adapter
  -> IExecutionBackend
       -> Remote Repo worker
       -> VS Code local node
```

## Why the split is stronger than a monolithic terminal core

- A plugin update can change parser, renderer, or provider without changing the
  Kernel or event schema.
- A broken terminal capability is isolated from filesystem, LSP, MCP, and code
  search plugins.
- The same two tools can run in Mode A and Mode B because behavior sits behind
  `ITerminalBackend`, not in the model-facing adapter.
- Compliance tests can validate the package, schemas, policy, and process
  lifecycle independently.

## Model-facing contract

Expose exactly two tools:

1. `term_exec`: finite command execution, separate stdout/stderr, deterministic
   exit code, timeout, output folding, and durable log.
2. `term_session`: PTY lifecycle (`spawn`, `send`, `wait_for`, `snapshot`,
   `kill`) for REPLs, watchers, and long-lived servers.

The preferred `term_exec` shape is:

```ts
{
  command: string;
  args: string[];
  cwd?: string;
  timeoutMs?: number;
}
```

`args` is separate from `command`, and the default runner uses `shell: false`.
A future explicit `shell` mode must be a separately approved capability rather
than a hidden parsing convention.

## Provider contract

```ts
interface ITerminalBackend {
  readonly mode: "REMOTE_REPO" | "VSCODE_LOCAL";
  exec(request: TermExecRequest, context: ToolScope): Promise<TermExecResult>;
  spawn(request: TermSpawnRequest, context: ToolScope): Promise<TermSession>;
  send(sessionId: string, input: string): Promise<void>;
  wait(sessionId: string, condition: TermWait): Promise<TermSnapshot>;
  snapshot(sessionId: string): Promise<TermSnapshot>;
  kill(sessionId: string, signal?: TerminateSignal): Promise<void>;
}
```

Remote Repo and VS Code implement this interface. The DSH tool adapter never
branches on model, shell, or client implementation details.

## Required runtime behavior

### Non-PTY execution

- Resolve `cwd` inside the assigned worktree; reject traversal and symlinks that
  escape it.
- Spawn the executable without a shell.
- Separate stdout/stderr.
- Kill the whole process group on timeout or cancellation.
- Record `command`, argv, cwd, start time, exit code, duration, agent run, and
  folded/raw log paths in the Event Store.

### PTY sessions

- Use `node-pty` in both modes so snapshots and wait semantics do not depend on
  the client.
- Feed output into an `@xterm/headless` terminal and return a clean 2-D text
  snapshot.
- `wait_for` supports a bounded regex or a stable screen hash for 500 ms.
- Session IDs are owned by `session_id + agent_run_id`; another run cannot
  send input to or kill them.
- In Remote Repo, an optional tmux provider may survive supervisor restart. The
  in-memory provider must recover or terminate leaked sessions explicitly.
- In VS Code, `vscode.Pseudoterminal` is only a mirror/input adapter. The
  canonical PTY state remains in the local node manager.

### Output folding

- Complete successful raw output is stored under
  `.scrapyard/logs/<run-id>.log`.
- Tool results remain within the configured character budget.
- On a successful test/build, return a concise summary.
- On failure, return exit code, failed case/diagnostic, and bounded tail/stack.
- ANSI/VT100 controls never reach the model directly.

## Policy

- `PLAN` mode does not expose terminal tools.
- `ACT` mode accepts pre-approved safe commands from policy only.
- Network, push, destructive deletion, privilege changes, and arbitrary shell
  opt-in require approval.
- The approval event is append-only and references the command hash and worktree.
- Every cancellation, timeout, and approval rejection is represented as a tool
  result; failures are never silently converted into success.

## Improvement over an ad-hoc DSH terminal command

The main improvement is not PTY itself. It is one adapter contract with
provider isolation:

- plugin package version can update independently;
- VS Code and Remote Repo share one snapshot/wait model;
- output parsers and terminal rendering are testable without a shell;
- policy and Task Route events are attached before process launch;
- a future terminal provider can replace local process execution, Docker exec,
  tmux, or VS Code transport without changing the model tool schema.

This is more complete than a monolithic DSH command while preserving DSH's
role as the single scoped runtime bus.
