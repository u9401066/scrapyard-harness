# User-Level Agent Plugins & Local Ecosystem Integration

User plugins require an explicit `SCRAPYARD_USER_PLUGIN_DIR`. Review each package
before enabling it. For the examples below, create a dedicated directory and
set `SCRAPYARD_USER_PLUGIN_DIR="$HOME/.scrapyard/plugins"` on the server.
Preinstall all dependencies. The isolated stdio transport cannot download
tools or call online services. Search features that require the public
internet will be unavailable. HTTP MCP is restricted to the declared
loopback origin. See [deployment limits](../../docs/local-inference.md).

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
