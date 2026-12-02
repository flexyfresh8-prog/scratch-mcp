# ScratchMCP installer - Windows PowerShell
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

Write-Host "== ScratchMCP install =="
try { node -v | Out-Null } catch { Write-Error "Node.js >=18 required. Install from https://nodejs.org" }
node -v

npm install --no-audit --no-fund
npm run build -w @scratchmcp/core
npm run build -w @scratchmcp/server
npm run build -w @scratchmcp/editor

Write-Host ""
Write-Host "Build complete."
Write-Host ""
Write-Host "Run the MCP server (stdio, for MCP clients):"
Write-Host "  node packages/server/dist/index.js --stdio"
Write-Host ""
Write-Host "Run with live editor + LAN access:"
Write-Host "  node packages/server/dist/index.js --http --port 8787 --token YOURTOKEN --project ./my-project --editor packages/editor/dist"
Write-Host "  Editor: http://<your-ip>:8787/?token=YOURTOKEN"
Write-Host ""
Write-Host "See README.md for MCP client configuration examples."
