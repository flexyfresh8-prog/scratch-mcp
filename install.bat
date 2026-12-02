@echo off
REM ScratchMCP installer - Windows cmd
cd /d "%~dp0"
echo == ScratchMCP install ==
node -v || (echo Node.js ^>=18 required & pause & exit /b 1)
npm install --no-audit --no-fund || goto :err
npm run build -w @scratchmcp/core || goto :err
npm run build -w @scratchmcp/server || goto :err
npm run build -w @scratchmcp/editor || goto :err
echo.
echo Build complete.
echo.
echo Run the MCP server (stdio, for MCP clients):
echo   node packages/server/dist/index.js --stdio
echo.
echo Run with live editor + LAN access:
echo   node packages/server/dist/index.js --http --port 8787 --token YOURTOKEN --project ./my-project --editor packages/editor/dist
echo   Editor: http://localhost:8787/?token=YOURTOKEN
echo.
echo See README.md for MCP client configuration examples.
exit /b 0
:err
echo Install failed.
pause
exit /b 1
