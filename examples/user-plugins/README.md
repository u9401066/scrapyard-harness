# User-Level Agent Plugins & Local Ecosystem Integration

`scrapyard-harness` automatically loads **User-Level Agent Plugins** from
`~/.scrapyard/plugins/` (override with `SCRAPYARD_USER_PLUGIN_DIR`) whenever
that directory exists — keeping domain MCP toolboxes strictly outside core
harness code.

## 1. Drop-In User Plugins

### `u9401066/pubmed-search-mcp` (native Agent Plugins 1.0)

`pubmed-search-mcp` already ships a compliant `plugins/pubmed-search/` directory:

```sh
mkdir -p ~/.scrapyard/plugins
git clone --depth 1 https://github.com/u9401066/pubmed-search-mcp.git /tmp/pubmed-search-mcp
cp -r /tmp/pubmed-search-mcp/plugins/pubmed-search ~/.scrapyard/plugins/pubmed-search
```

### `u9401066/nsforge-mcp` (91 symbolic derivation tools)

Install the executable once, then copy the Agent Plugin 1.0 wrapper from this directory:

```sh
uv tool install git+https://github.com/u9401066/nsforge-mcp
cp -r examples/user-plugins/nsforge-mcp ~/.scrapyard/plugins/nsforge-mcp
```

### `u9401066/asset-aware-mcp` (PDF / DOCX / PPTX / raster assets)

Install the executable once, then copy the wrapper:

```sh
uv tool install git+https://github.com/u9401066/asset-aware-mcp
cp -r examples/user-plugins/asset-aware-mcp ~/.scrapyard/plugins/asset-aware-mcp
```

All large MCP servers are queried through **`mcp.search_tools` (built-in BM25)**
before invoking `mcp.call`, keeping 26B/27B prompt prefixes compact and KV-cache
pure.

## 2. Pairing with `llama-mcp-router` and `llama-cot-sentinel` (Clef-Flash)

- **`u9401066/llama-mcp-router`**: point `SCRAPYARD_MODEL_BASE_URL=http://127.0.0.1:8090/v1`
  (or configure a route in `SCRAPYARD_MODEL_ROUTES_JSON`) when routing upstream
  `llama-server` MCP servers.
- **Clef-Flash `/v1/systemone` (`u9401066/llama-cot-sentinel` critic)**:
  start Clef-Flash on `llama-server` (`:8000`) and set:

```sh
SCRAPYARD_REASONING_CRITIC_URL="http://127.0.0.1:8000"
SCRAPYARD_MODEL_STREAMING="true"
```

`scrapyard-reasoning-assist` will stream live `reasoning_content` / `<think>`
deltas to `/monitor`, `/v1/ws`, and ACP while running ~50 ms SystemOne rule
checks during `reasoning.critique` — with full tool-calling preserved.
