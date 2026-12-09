---
name: nsforge-derivation
description: Offload symbolic math, formula derivation, dimensional verification, and provenance-tracked code generation to u9401066/nsforge-mcp via mcp.search_tools and mcp.call.
---

# NSForge Neurosymbolic Derivation

`nsforge-mcp` exposes 90+ symbolic tools. Never guess tool names or compute symbolic derivations by hand.

## Workflow
1. Call `mcp.search_tools` with `{"server": "nsforge", "query": "<concept or operation>", "limit": 5}` to retrieve only the relevant tool schemas.
2. Execute the derivation and verification gates through `mcp.call` (`server: "nsforge"`).
3. Record provenance ledger outputs before generating final TypeScript/Python algorithm code.
