# SPEC 02: Smart Terminal

See [Smart Terminal plugin design](smart-terminal-plugin-design.md) for the
runtime split, schemas, output policy, event model, and Mode A/Mode B backend
contract.

The installable package is:

```text
plugins/scrapyard-smart-terminal/
```

It is Agent Plugins 1.0 conformant and exposes the Scrapyard client extension:

- `terminal.exec`: structured argv, `shell: false`, deterministic exit;
- `terminal.session`: PTY spawn/send/wait/snapshot/kill.

`term_exec` is not a generic shell. A user-provided command token and argv array
are executed directly; dangerous commands fail closed until an explicit approval
path is supplied.
