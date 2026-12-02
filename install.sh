#!/usr/bin/env bash
# ScratchMCP installer — Linux / macOS
set -euo pipefail
cd "$(dirname "$0")"

echo "== ScratchMCP install =="
command -v node >/dev/null || { echo "Node.js >=18 required. Install from https://nodejs.org"; exit 1; }
node -v

npm install --no-audit --no-fund
npm run build -w @scratchmcp/core
npm run build -w @scratchmcp/server
npm run build -w @scratchmcp/editor

echo ""
echo "Build complete."
echo ""
echo "Run the MCP server (stdio, for MCP clients):"
echo "  node packages/server/dist/index.js --stdio"
echo ""
echo "Run with live editor + LAN access:"
echo "  node packages/server/dist/index.js --http --port 8787 --token YOURTOKEN --project ./my-project --editor packages/editor/dist"
echo "  Editor: http://<your-ip>:8787/?token=YOURTOKEN"
echo ""
echo "See README.md for MCP client configuration examples."
